// Runs the benchmarks: every variant on one core, one at a time, loaded with wrk from the others.
//   bun run.ts           a quick look (about three minutes), printed only
//   bun run.ts --write   the full run, saved to results/ and the docs page
// Options: --suite=basics|parts|production --rounds=5 --seconds=3 --only=hello,book
import { readFileSync } from 'node:fs'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { sign } from '@temenosjs/jwt'
import { RedisClient } from 'bun'
import { client, dropTables, seed } from './apps/db'
import { JWT_SECRET, REDIS_URL } from './apps/production/settings'
import { median, writeReport } from './report'

export interface Round {
  rps: number
  /** Processor time of the server per request, user and system. */
  cpuUs: number
  p50Ms: number
  p99Ms: number
  /** How much of its one core the server used: far below 1 means that something else was the limit. */
  busy: number
}
interface Named {
  name: string
  title: string
}
export interface Results {
  date: string
  machine: { cpu: string; cores: number; memoryGb: number; os: string }
  versions: Record<string, string>
  load: { connections: number; seconds: number; rounds: number }
  scenarios: Named[]
  variants: Named[]
  /** scenario → variant → one entry per round */
  rounds: Record<string, Record<string, Round[]>>
  startMs: Record<string, number[]>
  memoryMb: Record<string, number[]>
}

interface Scenario extends Named {
  path: string
  status: number
  post?: object
}
interface Variant extends Named {
  file: string
  env?: Record<string, string>
  /** The scenarios it takes part in. Default all of the suite. */
  only?: string[]
}
interface Suite {
  scenarios: Scenario[]
  variants: Variant[]
}

const BASICS: Scenario[] = [
  { name: 'hello', title: 'Small JSON answer', path: '/hello', status: 200 },
  { name: 'member', title: 'Validated path and query', path: '/members/42?loans=2', status: 200 },
  {
    name: 'loan',
    title: 'Validated JSON body',
    path: '/loans',
    status: 201,
    post: { title: 'Dune', days: 14 },
  },
  { name: 'book', title: 'One row from Postgres', path: '/books/4242', status: 200 },
  { name: 'books', title: '20 rows from Postgres', path: '/books?page=3', status: 200 },
]
const VARIANTS: Variant[] = [
  { name: 'bun', title: 'Plain Bun', file: 'bun.ts' },
  { name: 'elysia', title: 'Plain Elysia', file: 'elysia.ts' },
  {
    name: 'temenos-quiet',
    title: 'Temenos JS, no request log',
    file: 'temenos.ts',
    env: { REQUEST_LOG: 'off' },
  },
  { name: 'temenos', title: 'Temenos JS, defaults', file: 'temenos.ts' },
]

const BOOK = BASICS[3] as Scenario
const BOOKS = BASICS[4] as Scenario

const part = (name: string, title: string): Variant => ({
  name,
  title,
  file: 'parts.ts',
  env: { PART: name },
  only: ['hello'],
})
/** The same app as `part(name)`, loaded on the route with one query. */
const withQuery = (name: string, title: string): Variant => ({
  ...part(name, title),
  name: `${name}-query`,
  only: ['book'],
})

const SUITES: Record<string, Suite> = {
  basics: { scenarios: BASICS, variants: VARIANTS },
  // createApp() one part at a time; each title says what its step adds to the one before
  parts: {
    scenarios: [BASICS[0] as Scenario, BOOK],
    variants: [
      part('plain', 'Plain Elysia'),
      part('context', 'Request context'),
      part('timeout', 'Timeout and response defaults'),
      part('errors', 'Validation defaults, user lookup, error handling'),
      part('security', 'Security headers, CSRF, body limit'),
      part('services', 'Idempotency keys, tracing, plugins, health routes'),
      part('ratelimit', 'Rate limit'),
      part('log', 'Request log line'),
      withQuery('plain', 'Plain Elysia'),
      withQuery('context', 'Request context'),
      withQuery('ratelimit', 'Every other default, except the log line'),
      withQuery('query', '`database()`: joining transactions, watching for slow queries'),
    ],
  },
  production: {
    scenarios: [
      { name: 'me', title: 'Small JSON answer', path: '/me', status: 200 },
      {
        name: 'cached',
        title: 'One row, cached in Redis',
        path: '/books/4242/cached',
        status: 200,
      },
      BOOK,
      BOOKS,
      {
        name: 'borrow',
        title: 'Insert in a transaction',
        path: '/loans',
        status: 201,
        post: { title: 'Dune', days: 14 },
      },
    ],
    variants: [
      { name: 'bun', title: 'Plain Bun, features by hand', file: 'production/bun.ts' },
      { name: 'elysia', title: 'Plain Elysia, features by hand', file: 'production/elysia.ts' },
      { name: 'temenos', title: 'Temenos JS', file: 'production/temenos.ts' },
    ],
  },
}

const CONNECTIONS = 64
const PORT = Number(process.env.PORT ?? 3300)
const BASE = `http://127.0.0.1:${PORT}`
const here = (path: string) => join(import.meta.dir, path)

function option(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
}

async function output(command: string[]): Promise<string> {
  const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`${command.join(' ')} exited with ${code}\n${err}`)
  return out
}

const TICKS_PER_SECOND = Number(await output(['getconf', 'CLK_TCK']))
/** Seconds of processor time a process has used (user and system, all its threads). */
function cpuSeconds(pid: number): number {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return (Number(fields[11]) + Number(fields[12])) / TICKS_PER_SECOND
}

// sent on every request; only the production variants look at it
const TOKEN = await sign(
  { sub: 'member-1', role: 'member' },
  { secret: JWT_SECRET, expiresIn: '6h' },
)
const AUTHORIZATION = `Bearer ${TOKEN}`

const request = (s: Scenario) =>
  fetch(`${BASE}${s.path}`, {
    headers: { authorization: AUTHORIZATION },
    ...(s.post && {
      method: 'POST',
      body: JSON.stringify(s.post),
      headers: { authorization: AUTHORIZATION, 'content-type': 'application/json' },
    }),
  })

const UNITS: Record<string, number> = { us: 0.001, ms: 1, s: 1000 }
async function load(s: Scenario, pid: number, seconds: number): Promise<Round> {
  const script: string[] = []
  if (s.post) {
    const file = join(tmpdir(), `temenos-benchmark-${process.pid}.lua`)
    await Bun.write(
      file,
      `wrk.method = "POST"\nwrk.body = '${JSON.stringify(s.post)}'\nwrk.headers["Content-Type"] = "application/json"\n`,
    )
    script.push('-s', file)
  }
  const cpuBefore = cpuSeconds(pid)
  const started = performance.now()
  const cores = `1-${cpus().length - 1}`
  // biome-ignore format: one command
  const out = await output(['taskset', '-c', cores, 'wrk', '-t2', `-c${CONNECTIONS}`, `-d${seconds}s`, '--latency', '-H', `Authorization: ${AUTHORIZATION}`, ...script, `${BASE}${s.path}`])
  const cpu = cpuSeconds(pid) - cpuBefore
  const wall = (performance.now() - started) / 1000
  if (/Non-2xx|Socket errors/.test(out)) throw new Error(`${s.name}: requests failed\n${out}`)
  const time = (percent: string) => {
    const [, value, unit] =
      new RegExp(`^\\s+${percent}%\\s+([\\d.]+)(us|ms|s)`, 'm').exec(out) ?? []
    return Number(value) * (UNITS[unit ?? ''] ?? Number.NaN)
  }
  const requests = Number(/(\d+) requests in/.exec(out)?.[1])
  const result = {
    rps: Number(/Requests\/sec:\s+([\d.]+)/.exec(out)?.[1]),
    cpuUs: Number(((cpu * 1e6) / requests).toFixed(2)),
    p50Ms: time('50'),
    p99Ms: time('99'),
    busy: Number((cpu / wall).toFixed(2)),
  }
  if (Object.values(result).some(Number.isNaN))
    throw new Error(`could not read wrk's output\n${out}`)
  return result
}

async function start(variant: Variant) {
  const started = performance.now()
  const child = Bun.spawn(['taskset', '-c', '0', process.execPath, here(`apps/${variant.file}`)], {
    cwd: import.meta.dir,
    env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), ...variant.env },
    // read and thrown away: writing the log to a pipe is part of what a request costs
    stdout: 'pipe',
    stderr: 'inherit',
  })
  void child.stdout.pipeTo(new WritableStream())
  while (true) {
    const answered = await fetch(`${BASE}/hello`).then(
      (r) => r.ok,
      () => false,
    )
    if (answered) break
    if (child.exitCode !== null) throw new Error(`${variant.name} did not start`)
    if (performance.now() - started > 15_000) throw new Error(`${variant.name} does not answer`)
    await Bun.sleep(2)
  }
  return { child, startMs: Math.round(performance.now() - started) }
}

async function versions(redis?: string): Promise<Record<string, string>> {
  const version = async (path: string) => (await Bun.file(path).json()).version as string
  const [{ server_version }] = await client`show server_version`
  return {
    'Temenos JS': `${await version(here('../../packages/temenos/package.json'))} (${(await output(['git', 'log', '-1', '--format=%h', '--', here('../../packages/temenos/src'), here('../../plugins')])).trim()})`,
    Bun: Bun.version,
    Elysia: await version(Bun.resolveSync('elysia/package.json', import.meta.dir)),
    'Drizzle ORM': await version(Bun.resolveSync('drizzle-orm/package.json', import.meta.dir)),
    PostgreSQL: String(server_version).split(' ')[0] as string,
    ...(redis && { Redis: redis }),
  }
}

async function runSuite(name: string, suite: Suite, rounds: number, seconds: number) {
  const { scenarios, variants } = suite
  const results: Results = {
    date: new Date().toISOString().slice(0, 10),
    machine: {
      cpu: cpus()[0]?.model ?? 'unknown processor',
      cores: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      os: `Linux ${release()}`,
    },
    versions: await versions(name === 'production' ? await redisVersion() : undefined),
    load: { connections: CONNECTIONS, seconds, rounds },
    scenarios: scenarios.map(({ name, title }) => ({ name, title })),
    variants: variants.map(({ name, title }) => ({ name, title })),
    rounds: {},
    startMs: {},
    memoryMb: {},
  }

  const answers = new Map<string, string>()
  for (let round = 0; round < rounds; round++) {
    // a different variant goes first each round, so a slow moment of the machine hits all of them
    const order = variants.map((_, i) => variants[(i + round) % variants.length] as Variant)
    for (const variant of order) {
      const { child, startMs } = await start(variant)
      try {
        for (const s of scenarios) {
          if (variant.only && !variant.only.includes(s.name)) continue
          // every variant must give the same answer, or the comparison means nothing
          const response = await request(s)
          const answer = `${response.status} ${await response.text()}`
          const expected = answers.get(s.name) ?? answer
          answers.set(s.name, expected)
          if (response.status !== s.status || answer !== expected)
            throw new Error(`${variant.name} answers ${s.name} with ${answer}, not ${expected}`)
          // a process that serves one route only has had no earlier load to compile its code
          await load(s, child.pid, variant.only ? 2 : 1)
          const measured = await load(s, child.pid, seconds)
          results.rounds[s.name] ??= {}
          const byVariant = results.rounds[s.name] as Record<string, Round[]>
          byVariant[variant.name] = [...(byVariant[variant.name] ?? []), measured]
          console.log(
            `${name} ${round + 1}/${rounds} ${s.name.padEnd(7)} ${variant.name.padEnd(14)} ${measured.rps.toFixed(0).padStart(7)} rps ${measured.cpuUs.toFixed(1).padStart(6)} µs CPU  p99 ${measured.p99Ms.toFixed(2)} ms  core ${Math.round(measured.busy * 100)}%`,
          )
        }
        const status = readFileSync(`/proc/${child.pid}/status`, 'utf8')
        const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1])
        results.memoryMb[variant.name] = [
          ...(results.memoryMb[variant.name] ?? []),
          Math.round(rss / 1024),
        ]
        results.startMs[variant.name] = [...(results.startMs[variant.name] ?? []), startMs]
      } finally {
        child.kill('SIGKILL')
        await child.exited
      }
    }
  }
  return results
}

function print(name: string, results: Results) {
  const value = (scenario: string, variant: string) => {
    const measured = results.rounds[scenario]?.[variant]
    return measured && Math.round(median(measured.map((r) => r.rps)))
  }
  console.log(`\n${name}: requests per second (median)`)
  console.table(
    results.variants.map((v) => ({
      variant: v.title,
      ...Object.fromEntries(results.scenarios.map((s) => [s.title, value(s.name, v.name) ?? ''])),
    })),
  )
}

async function main() {
  if (
    process.platform !== 'linux' ||
    !Bun.which('wrk') ||
    !Bun.which('taskset') ||
    cpus().length < 3
  )
    throw new Error('The benchmarks need Linux, at least 3 cores, and wrk and taskset installed.')
  const write = process.argv.includes('--write')
  const only = option('only')?.split(',')
  if (write && only) throw new Error('--write needs every scenario: leave --only out')
  const names = option('suite')?.split(',') ?? Object.keys(SUITES)
  const rounds = Number(option('rounds') ?? (write ? 5 : 1))
  const seconds = Number(option('seconds') ?? (write ? 3 : 2))

  // keep this process off the server's core
  await output(['taskset', '-cp', `1-${cpus().length - 1}`, String(process.pid)])
  if (names.includes('production')) await redisVersion()
  await seed()
  for (const name of names) {
    const suite = SUITES[name]
    if (!suite) throw new Error(`--suite: one of ${Object.keys(SUITES).join(', ')}`)
    const scenarios = suite.scenarios.filter((s) => !only || only.includes(s.name))
    if (scenarios.length === 0) continue
    const results = await runSuite(name, { ...suite, scenarios }, rounds, seconds)
    print(name, results)
    if (write)
      await Bun.write(here(`results/${name}.json`), `${JSON.stringify(results, null, 2)}\n`)
  }
  await dropTables()
  if (write) {
    await writeReport()
    console.log('Wrote results/ and docs/guides/benchmarks.md')
  }
}

/** Fails now, with the address, rather than after the other suites ran. */
async function redisVersion(): Promise<string> {
  const redis = new RedisClient(REDIS_URL, { connectionTimeout: 2000, autoReconnect: false })
  try {
    return /redis_version:(\S+)/.exec(await redis.send('INFO', ['server']))?.[1] ?? 'unknown'
  } catch (cause) {
    throw new Error(`No Redis at ${REDIS_URL}. Set REDIS_URL, or leave out --suite=production.`, {
      cause,
    })
  } finally {
    redis.close()
  }
}

if (import.meta.main) {
  await main()
  process.exit(0)
}
