// Runs the benchmarks: every variant on one core, one at a time, loaded with wrk from the others.
//   bun run.ts           a quick look (about a minute), printed only
//   bun run.ts --write   the full run, saved to results/latest.json and the docs page
// Options: --rounds=5 --seconds=4 --only=hello,book
import { readFileSync } from 'node:fs'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { client, seed } from './apps/db'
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
}

const SCENARIOS: Scenario[] = [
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
    title: 'Temenos, no request log',
    file: 'temenos.ts',
    env: { REQUEST_LOG: 'off' },
  },
  { name: 'temenos', title: 'Temenos, defaults', file: 'temenos.ts' },
]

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

const request = (s: Scenario) =>
  fetch(`${BASE}${s.path}`, {
    ...(s.post && {
      method: 'POST',
      body: JSON.stringify(s.post),
      headers: { 'content-type': 'application/json' },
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
  const out = await output(['taskset', '-c', cores, 'wrk', '-t2', `-c${CONNECTIONS}`, `-d${seconds}s`, '--latency', ...script, `${BASE}${s.path}`])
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

async function versions(): Promise<Record<string, string>> {
  const version = async (path: string) => (await Bun.file(path).json()).version as string
  const [{ server_version }] = await client`show server_version`
  return {
    Temenos: `${await version(here('../../packages/temenos/package.json'))} (${(await output(['git', 'rev-parse', '--short', 'HEAD'])).trim()})`,
    Bun: Bun.version,
    Elysia: await version(Bun.resolveSync('elysia/package.json', import.meta.dir)),
    'Drizzle ORM': await version(Bun.resolveSync('drizzle-orm/package.json', import.meta.dir)),
    PostgreSQL: String(server_version).split(' ')[0] as string,
  }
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
  const scenarios = SCENARIOS.filter((s) => !only || only.includes(s.name))
  if (scenarios.length === 0) throw new Error(`--only: ${SCENARIOS.map((s) => s.name).join(', ')}`)
  const rounds = Number(option('rounds') ?? (write ? 5 : 1))
  const seconds = Number(option('seconds') ?? (write ? 3 : 2))

  // keep this process off the server's core
  await output(['taskset', '-cp', `1-${cpus().length - 1}`, String(process.pid)])
  await seed()

  const results: Results = {
    date: new Date().toISOString().slice(0, 10),
    machine: {
      cpu: cpus()[0]?.model ?? 'unknown processor',
      cores: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      os: `Linux ${release()}`,
    },
    versions: await versions(),
    load: { connections: CONNECTIONS, seconds, rounds },
    scenarios: scenarios.map(({ name, title }) => ({ name, title })),
    variants: VARIANTS.map(({ name, title }) => ({ name, title })),
    rounds: {},
    startMs: {},
    memoryMb: {},
  }

  const answers = new Map<string, string>()
  for (let round = 0; round < rounds; round++) {
    // a different variant goes first each round, so a slow moment of the machine hits all of them
    const order = VARIANTS.map((_, i) => VARIANTS[(i + round) % VARIANTS.length] as Variant)
    for (const variant of order) {
      const { child, startMs } = await start(variant)
      try {
        for (const s of scenarios) {
          // every variant must give the same answer, or the comparison means nothing
          const response = await request(s)
          const answer = `${response.status} ${await response.text()}`
          const expected = answers.get(s.name) ?? answer
          answers.set(s.name, expected)
          if (response.status !== s.status || answer !== expected)
            throw new Error(`${variant.name} answers ${s.name} with ${answer}, not ${expected}`)
          await load(s, child.pid, 1) // warm up
          const measured = await load(s, child.pid, seconds)
          results.rounds[s.name] ??= {}
          const byVariant = results.rounds[s.name] as Record<string, Round[]>
          byVariant[variant.name] = [...(byVariant[variant.name] ?? []), measured]
          console.log(
            `${round + 1}/${rounds} ${s.name.padEnd(7)} ${variant.name.padEnd(14)} ${measured.rps.toFixed(0).padStart(7)} rps ${measured.cpuUs.toFixed(1).padStart(6)} µs CPU  p99 ${measured.p99Ms.toFixed(2)} ms  core ${Math.round(measured.busy * 100)}%`,
          )
        }
        const rss = Number(
          /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, 'utf8'))?.[1],
        )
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

  await client`drop table benchmark_books`

  console.log('\nRequests per second (median)')
  console.table(
    Object.fromEntries(
      scenarios.map((s) => [
        s.title,
        Object.fromEntries(
          VARIANTS.map((v) => [
            v.title,
            Math.round(median(results.rounds[s.name]?.[v.name]?.map((r) => r.rps) ?? [])),
          ]),
        ),
      ]),
    ),
  )
  if (write) {
    await Bun.write(here('results/latest.json'), `${JSON.stringify(results, null, 2)}\n`)
    await writeReport()
    console.log('Wrote results/latest.json and docs/guides/benchmarks.md')
  }
}

if (import.meta.main) {
  await main()
  process.exit(0)
}
