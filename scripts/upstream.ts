// Tries the newest version of a third-party package that a published package builds on, so a break is
// found here before an app installs it (ADR-190). upstream.yml runs it every week for each of them.
//
//   bun scripts/upstream.ts list                     the packages to try, as JSON
//   bun scripts/upstream.ts check mongodb [8.0.0]    install that version (default: the newest) and run
//                                                    the type check and the tests of what uses it
//   bun scripts/upstream.ts report <dir> <list>      the results of a whole run as Markdown; prints
//                                                    nothing when nothing needs doing
//
// `check` edits package.json files and bun.lock: run it on a clean tree and undo with `git restore .`.
// It needs the services of docker-compose.yml. Elysia is not here: `elysia-canary` in ci.yml tries it.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Manifest {
  name: string
  private?: boolean
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  overrides?: Record<string, string>
}
export interface Result {
  package: string
  version: string
  passed: boolean
  /** The ranges that refuse the version: whose, and of which package of the group. */
  outside: { plugin: string; package: string; version: string }[]
}

const root = join(import.meta.dir, '..')
const RESULTS = join(root, '.test-results')

/** Packages released together, tried together: the first is the name of the group. */
const TOGETHER: [string, RegExp][] = [
  // two majors side by side: `prisma7` is `npm:prisma@^7` in our devDependencies
  ['prisma', /^(prisma$|@prisma\/orm-)/],
  ['@prisma/client', /^(prisma7$|@prisma\/(client|adapter-))/],
  ['@opentelemetry/api', /^@opentelemetry\//],
  ['@nats-io/transport-node', /^@nats-io\//],
  ['drizzle-orm', /^drizzle-(orm|kit|typebox)$/],
  ['bullmq', /^(bullmq|ioredis)$/],
  ['react', /^react(-dom)?$/],
  ['@mikro-orm/postgresql', /^@mikro-orm\//],
  ['@aws-sdk/client-dynamodb', /^@aws-sdk\/(client|lib)-dynamodb$/],
]

/**
 * Major versions we know the plugin does not work with yet, and whose range keeps apps off them. The
 * newest version of the major given here is tried instead, so the weekly run stays useful.
 */
const HELD: Record<string, { major: number; reason: string }> = {
  prisma7: {
    major: 7,
    reason: 'It is the command line tool of @prisma/client 7; Prisma 8 is tried as `prisma`',
  },
}

/** The group a package is tried with; `@types/x` goes with `x`. */
export function groupOf(name: string): string {
  const plain = name.startsWith('@types/') ? name.slice(7).replace(/^(.+)__/, '@$1/') : name
  return TOGETHER.find(([, members]) => members.test(plain))?.[0] ?? plain
}

const isOurs = (name: string) => name === 'temenos' || name.startsWith('@temenosjs/')

/** What an app installs with a published package: its dependencies and peers that are not ours. */
export function builtOn(m: Manifest): [name: string, range: string][] {
  return Object.entries({ ...m.dependencies, ...m.peerDependencies }).filter(
    ([name, range]) => !isOurs(name) && !range.startsWith('workspace:'),
  )
}

/** Whether a range accepts every future major version. */
export const isOpenEnded = (range: string) => Bun.semver.satisfies('99999.0.0', range)

export function workspaces(...folders: string[]): { dir: string; manifest: Manifest }[] {
  return folders
    .flatMap((f) => (f === 'docs' ? [f] : readdirSync(join(root, f)).map((name) => join(f, name))))
    .filter((dir) => existsSync(join(root, dir, 'package.json')))
    .map((dir) => ({
      dir,
      manifest: JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as Manifest,
    }))
}

export const published = () => workspaces('packages', 'plugins').filter((w) => !w.manifest.private)

export function list(): string[] {
  const names = published().flatMap((w) => builtOn(w.manifest).map(([name]) => groupOf(name)))
  return [...new Set(names)].filter((name) => name !== 'elysia').sort()
}

/** The name on npm: `prisma` for a dependency written as `"prisma7": "npm:prisma@^7"`. */
const ALIASES: Record<string, string> = { prisma7: 'prisma' }

async function newest(name: string): Promise<string> {
  const published = ALIASES[name] ?? name
  const response = await fetch(`https://registry.npmjs.org/${published.replace('/', '%2F')}`)
  if (!response.ok) throw new Error(`${name}: the npm registry answered ${response.status}`)
  const { 'dist-tags': tags, versions } = (await response.json()) as {
    'dist-tags': { latest: string }
    versions: Record<string, unknown>
  }
  const held = HELD[name]
  if (!held || Bun.semver.satisfies(tags.latest, `^${held.major}`)) return tags.latest
  console.log(`${name}: trying ${held.major}.x, not ${tags.latest}. ${held.reason}`)
  const allowed = Object.keys(versions).filter(
    (v) => /^[\d.]+$/.test(v) && v.startsWith(`${held.major}.`),
  )
  return allowed.sort(Bun.semver.order).at(-1) ?? tags.latest
}

function run(cwd: string, ...cmd: string[]): boolean {
  console.log(`\n$ ${cmd.join(' ')}  (${cwd})`)
  return (
    Bun.spawnSync(cmd, { cwd: join(root, cwd), stdout: 'inherit', stderr: 'inherit' }).exitCode ===
    0
  )
}

async function check(group: string, wanted?: string): Promise<Result> {
  const versions = new Map<string, string>()
  const versionOf = async (name: string) => {
    const known = versions.get(name)
    if (known) return known
    const version = name === group && wanted ? wanted : await newest(name)
    versions.set(name, version)
    return version
  }
  const users = published().filter((w) =>
    builtOn(w.manifest).some(([name]) => groupOf(name) === group),
  )
  if (users.length === 0) throw new Error(`No published package builds on ${group}`)

  // Every workspace moves, so there is one copy of the package and not an old one beside it. A peer
  // range stays as it is: it is what the result is compared with.
  const save = (dir: string, manifest: Manifest) =>
    writeFileSync(join(root, dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  for (const { dir, manifest } of workspaces('packages', 'plugins', 'spikes', 'tools', 'docs')) {
    let changed = false
    for (const field of ['dependencies', 'devDependencies'] as const) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        if (groupOf(name) !== group) continue
        const alias = ALIASES[name] ? `npm:${ALIASES[name]}@` : ''
        ;(manifest[field] as Record<string, string>)[name] = `${alias}${await versionOf(name)}`
        changed = true
      }
    }
    if (changed) save(dir, manifest)
  }
  const main: Manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  for (const name of Object.keys(main.overrides ?? {}))
    if (groupOf(name) === group) delete main.overrides?.[name]
  save('.', main)

  const version = await versionOf(group)
  const outside: Result['outside'] = []
  for (const { manifest } of users) {
    for (const [name, range] of builtOn(manifest)) {
      if (groupOf(name) !== group) continue
      const version = await versionOf(name)
      if (!Bun.semver.satisfies(version, range))
        outside.push({ plugin: manifest.name, package: name, version })
    }
  }
  console.log(
    `${[...versions].map(([n, v]) => `${n} ${v}`).join(', ')}: used by ${users.map((u) => u.manifest.name).join(', ')}`,
  )

  let passed = run('.', 'bun', 'install')
  if (passed) {
    for (const { dir } of users) passed = run(dir, 'bun', 'run', 'typecheck') && passed
    const report = join(RESULTS, 'junit.xml')
    mkdirSync(RESULTS, { recursive: true })
    passed =
      run(
        '.',
        ...['bun', 'test', '--reporter=junit', `--reporter-outfile=${report}`],
        ...users.map((u) => `./${u.dir}/`),
      ) && passed
    // a test that skips says nothing about the new version
    passed = run('.', 'bun', 'scripts/check-skips.ts', report) && passed
  }
  return { package: group, version, passed, outside }
}

/**
 * The text of the issue, or '' when there is nothing to do. The results come from jobs that ran
 * third-party code, so only names we asked for and plain versions are taken from them.
 */
export function report(expected: string[], results: Result[], runUrl?: string): string {
  const failed: string[] = []
  const widen: string[] = []
  const plain = (version: unknown) => /^\d+\.\d+\.\d+[\w.+-]*$/.test(String(version))
  const uses = new Set(
    published().flatMap((w) => builtOn(w.manifest).map(([name]) => `${w.manifest.name} ${name}`)),
  )
  for (const name of expected) {
    const r = results.find((x) => x?.package === name)
    if (!r || !plain(r.version)) {
      failed.push(`- \`${name}\`: the check did not finish`)
      continue
    }
    const who = (Array.isArray(r.outside) ? r.outside : [])
      .filter((o) => uses.has(`${o?.plugin} ${o?.package}`) && plain(o.version))
      .map((o) => `\`${o.plugin}\` (\`${o.package}\` ${o.version})`)
      .join(', ')
    if (r.passed !== true)
      failed.push(
        `- \`${name}\` ${r.version}${who ? ` (not allowed yet by ${who}, so apps are safe)` : ' (**apps can install it now**)'}`,
      )
    else if (who) widen.push(`- \`${name}\` ${r.version}: allow it in ${who}`)
  }
  if (failed.length === 0 && widen.length === 0) return ''
  return [
    'The weekly check of the newest version of every package Temenos JS builds on found something to do.',
    ...(failed.length ? ['', '### Fails with the newest version', '', ...failed] : []),
    ...(widen.length ? ['', '### Passes, but our range does not allow it yet', '', ...widen] : []),
    '',
    ...(runUrl ? [`[The run, with a log per package](${runUrl})`, ''] : []),
    'Repeat one on your machine: `bun scripts/upstream.ts check <package>`.',
  ].join('\n')
}

if (import.meta.main) {
  const [command, first, second] = process.argv.slice(2)
  if (command === 'list') console.log(JSON.stringify(list()))
  else if (command === 'check' && first) {
    const result = await check(first, second)
    mkdirSync(RESULTS, { recursive: true })
    writeFileSync(join(RESULTS, 'upstream.json'), JSON.stringify(result))
    const range = result.outside.length
      ? `, outside the range of ${result.outside.map((o) => `${o.plugin} (${o.package})`).join(', ')}`
      : ''
    console.log(
      `\n${result.package} ${result.version}: ${result.passed ? 'passes' : 'FAILS'}${range}`,
    )
    process.exit(result.passed ? 0 : 1)
  } else if (command === 'report' && first && second) {
    // one folder per job, as actions/download-artifact writes them
    const results = existsSync(first)
      ? readdirSync(first).flatMap((name) => {
          try {
            return [JSON.parse(readFileSync(join(first, name, 'upstream.json'), 'utf8')) as Result]
          } catch {
            return []
          }
        })
      : []
    const text = report(JSON.parse(second), results, process.env.RUN_URL)
    if (text) console.log(text)
  } else {
    console.error(
      'usage: bun scripts/upstream.ts list | check <package> [version] | report <dir> <list>',
    )
    process.exit(2)
  }
}
