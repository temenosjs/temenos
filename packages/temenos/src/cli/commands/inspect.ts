import { existsSync } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import type { RouteSummary } from '../../elysia/inspect'
import {
  DIALECT_LABELS,
  migrationsFolder,
  otherDatabase,
  readDialect,
  usesPrisma,
} from '../dialect'
import { CliError } from '../errors'
import { migrationFiles, scanMigrations } from '../inspect/migrations'
import {
  findCycles,
  MODULE_KINDS,
  readModules,
  readSources,
  type SourceFile,
} from '../inspect/source'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'
import { checkLines, method, success, table, out as ui } from '../ui'

function requireApp(ctx: CommandContext): { root: string; app: string } {
  const project = ctx.project()
  if (!existsSync(project.app))
    throw new CliError(
      'NO_APP',
      `${relative(project.root, project.app)} does not exist. Set 'app' in temenos.config.ts to the file that exports the app.`,
    )
  return { root: project.root, app: project.app }
}

// ---------------------------------------------------------------- tmn routes

export const routesCommand: Command = {
  name: 'routes',
  summary: 'List every route: method, path, who may call it, inputs and documented errors',
  usage: 'routes [--all] [--tag <name>]',
  flags: {
    all: {
      type: 'boolean',
      description: 'include hidden routes (/health, /ready, /metrics, the API reference)',
    },
    tag: { type: 'string', description: 'only the routes of this tag (a module name)' },
  },
  async run(ctx) {
    const { root, app } = requireApp(ctx)
    const { routes } = await inspectApp<{ routes: RouteSummary[] }>(root, app, 'routes')
    const tag = typeof ctx.flags.tag === 'string' ? ctx.flags.tag.toLowerCase() : undefined
    const shown = routes.filter(
      (r) => (ctx.flags.all === true || !r.hidden) && (!tag || r.tag.toLowerCase() === tag),
    )
    const rows = [['METHOD', 'PATH', 'ACCESS', 'TAG', 'INPUT', 'ERRORS']]
    for (const r of shown) {
      rows.push([
        r.method,
        r.path,
        r.access === 'role' ? `role ${r.roles.join(',')}` : r.access,
        r.tag || '-',
        (['body', 'query', 'params'] as const).filter((k) => r.input[k]).join(',') || '-',
        r.errors.map((e) => e.split(' ')[0]).join(' '),
      ])
    }
    ctx.print(
      shown.length
        ? table(rows, (cell, column) =>
            column === 0
              ? method(cell)
              : column === 1
                ? ui.bold(cell)
                : column === 5
                  ? ui.dim(cell)
                  : cell,
          )
        : 'no routes',
    )
    return { routes: shown }
  },
}

// ---------------------------------------------------------------- tmn openapi

type OpenApiDoc = { paths?: Record<string, Record<string, unknown>> }

/** `METHOD /path` of every operation added, removed or changed between two documents. */
export function openapiChanges(
  before: OpenApiDoc,
  after: OpenApiDoc,
): { added: string[]; removed: string[]; changed: string[] } {
  const operations = (doc: OpenApiDoc) => {
    const found = new Map<string, string>()
    for (const [path, item] of Object.entries(doc.paths ?? {}))
      for (const [verb, op] of Object.entries(item ?? {}))
        found.set(`${verb.toUpperCase()} ${path}`, JSON.stringify(op))
    return found
  }
  const was = operations(before)
  const now = operations(after)
  return {
    added: [...now.keys()].filter((k) => !was.has(k)),
    removed: [...was.keys()].filter((k) => !now.has(k)),
    changed: [...now.keys()].filter((k) => was.has(k) && was.get(k) !== now.get(k)),
  }
}

export const openapiCommand: Command = {
  name: 'openapi',
  summary: 'Write the OpenAPI document to a file, or check that the committed one is current',
  usage: 'openapi [--out <file>] [--check]',
  flags: {
    out: {
      type: 'string',
      description: 'where to write it (default openapi.json in the project folder)',
    },
    check: {
      type: 'boolean',
      description: 'write nothing; fail when the file differs from what the app serves (for CI)',
    },
  },
  async run(ctx) {
    const { root, app } = requireApp(ctx)
    const { spec } = await inspectApp<{ spec: OpenApiDoc }>(root, app, 'openapi')
    const out = resolve(root, typeof ctx.flags.out === 'string' ? ctx.flags.out : 'openapi.json')
    const text = `${JSON.stringify(spec, null, 2)}\n`
    const paths = Object.keys(spec.paths ?? {}).length
    const output = relative(root, out)
    if (ctx.flags.check === true) {
      if (!existsSync(out))
        throw new CliError(
          'OPENAPI_MISSING',
          `${output} does not exist. Run 'tmn openapi${ctx.flags.out ? ` --out ${output}` : ''}' and commit it.`,
        )
      const current = await readFile(out, 'utf8')
      if (current === text) {
        ctx.print(success(`${output} is up to date (${paths} paths)`))
        return { output, paths, upToDate: true }
      }
      let changes: ReturnType<typeof openapiChanges> | undefined
      try {
        changes = openapiChanges(JSON.parse(current) as OpenApiDoc, spec)
      } catch {
        changes = undefined
      }
      const lines: string[] = []
      if (changes) {
        for (const k of changes.added) lines.push(`  + ${k}`)
        for (const k of changes.removed) lines.push(`  - ${k}`)
        for (const k of changes.changed) lines.push(`  ~ ${k}`)
      }
      if (lines.length)
        ctx.print(`${output} differs from what the app serves:\n${lines.join('\n')}`)
      throw new CliError(
        'OPENAPI_OUTDATED',
        `${output} is out of date${lines.length ? '' : ' (outside the operations: info, servers, components or formatting)'}. Run 'tmn openapi${ctx.flags.out ? ` --out ${output}` : ''}' and commit it.`,
        1,
        { output, ...(changes ?? {}) },
      )
    }
    await writeFile(out, text)
    ctx.print(success(`wrote ${output} (${paths} paths)`))
    return { output, paths }
  },
}

// ---------------------------------------------------------------- tmn graph

interface Dependency {
  module: string
  /** `from-file -> to-file` for each import. */
  via: string[]
}

interface Graph {
  modules: { name: string; dependsOn: Dependency[] }[]
  cycles: string[][]
}

export function buildGraph(sources: readonly SourceFile[], names: readonly string[]): Graph {
  const byFile = new Map(sources.map((s) => [s.file, s]))
  const modules = names.map((name) => {
    const found = new Map<string, Set<string>>()
    // a test may import any module it exercises: that is not a dependency of the module itself
    for (const source of sources.filter((s) => s.module === name && s.kind !== 'test')) {
      for (const ref of source.imports) {
        const target = ref.target ? byFile.get(ref.target) : undefined
        if (!target?.module || target.module === name) continue
        const via = found.get(target.module) ?? new Set<string>()
        via.add(`${source.rel.split('/').pop()} -> ${target.rel.split('/').pop()}`)
        found.set(target.module, via)
      }
    }
    const dependsOn = [...found]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([module, via]) => ({ module, via: [...via].sort() }))
    return { name, dependsOn }
  })
  // loops between modules: a module that (indirectly) depends on itself
  const edges = new Map(modules.map((m) => [m.name, m.dependsOn.map((d) => d.module)]))
  const cycles: string[][] = []
  const seen = new Set<string>()
  const visit = (node: string, path: string[]): void => {
    const at = path.indexOf(node)
    if (at >= 0) {
      const loop = path.slice(at)
      const key = [...loop].sort().join('|')
      if (!seen.has(key)) {
        seen.add(key)
        cycles.push(loop)
      }
      return
    }
    for (const next of edges.get(node) ?? []) visit(next, [...path, node])
  }
  for (const name of names) visit(name, [])
  return { modules, cycles }
}

export const graphCommand: Command = {
  name: 'graph',
  summary: 'Show which modules depend on which',
  usage: 'graph [--mermaid]',
  flags: {
    mermaid: { type: 'boolean', description: 'print a Mermaid flowchart instead of the list' },
  },
  async run(ctx) {
    const { srcDir } = ctx.project()
    const sources = await readSources(srcDir)
    const names = (await readModules(srcDir)).map((m) => m.name)
    const graph = buildGraph(sources, names)
    if (ctx.flags.mermaid === true) {
      const lines = ['flowchart LR', ...graph.modules.map((m) => `  ${m.name}`)]
      for (const m of graph.modules)
        for (const d of m.dependsOn) lines.push(`  ${m.name} --> ${d.module}`)
      ctx.print(lines.join('\n'))
    } else if (graph.modules.length === 0) {
      ctx.print('no modules (src/modules/ is empty or missing)')
    } else {
      for (const m of graph.modules) {
        ctx.print(
          m.dependsOn.length
            ? `${ui.cyan(m.name)} ${ui.dim('->')} ${m.dependsOn.map((d) => d.module).join(', ')}`
            : ui.cyan(m.name),
        )
      }
      for (const loop of graph.cycles)
        ctx.print(`${ui.red('circular:')} ${[...loop, loop[0]].join(' -> ')}`)
    }
    return graph
  },
}

// ---------------------------------------------------------------- tmn doctor

type Status = 'ok' | 'warn' | 'error' | 'skipped'
interface Check {
  id: string
  status: Status
  message: string
}

async function installedPackage(
  root: string,
  name: string,
): Promise<{ version?: string; peerDependencies?: Record<string, string> } | undefined> {
  let dir = root
  for (;;) {
    const file = join(dir, 'node_modules', name, 'package.json')
    if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'))
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

async function installedVersion(root: string, name: string): Promise<string | undefined> {
  return (await installedPackage(root, name))?.version
}

async function ownPackage(): Promise<{
  version: string
  peerDependencies: Record<string, string>
}> {
  let dir = import.meta.dir
  for (;;) {
    const file = join(dir, 'package.json')
    if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'))
    const parent = dirname(dir)
    if (parent === dir) throw new CliError('INTERNAL', 'the package.json of temenos was not found')
    dir = parent
  }
}

const DB_IMPORT =
  /^(drizzle-orm|drizzle-orm\/.*|@prisma\/.*|kysely|mongodb|mongoose|typeorm|sequelize|@mikro-orm\/.*|@aws-sdk\/(client|lib)-dynamodb|@temenosjs\/drizzle\/(?!(?:(?:mysql|sqlite)(?:\/columns)?|columns)$).*)$/

async function moduleChecks(srcDir: string): Promise<Check[]> {
  const checks: Check[] = []
  const modules = await readModules(srcDir)
  const sources = await readSources(srcDir)
  const problems = { files: [] as string[], database: [] as string[], imports: [] as string[] }
  for (const m of modules) {
    const expected = MODULE_KINDS.map((k) => `${m.name}.${k}.ts`)
    for (const file of expected)
      if (!m.files.includes(file)) problems.files.push(`modules/${m.name}: missing ${file}`)
    for (const file of m.files)
      if (!expected.includes(file))
        problems.files.push(
          `modules/${m.name}: unexpected ${file} (a module has exactly ${expected.join(', ')})`,
        )
  }
  const byFile = new Map(sources.map((s) => [s.file, s]))
  for (const source of sources) {
    for (const ref of source.imports) {
      if (source.module && source.kind === 'routes') {
        const target = ref.target ? byFile.get(ref.target) : undefined
        const dbFile =
          target && (/^database\//.test(target.rel) || /^db(\/index)?\.ts$/.test(target.rel))
        if (DB_IMPORT.test(ref.specifier) || dbFile)
          problems.database.push(
            `${source.rel} imports ${ref.specifier}: routes call the service, never the database`,
          )
      }
      const target = ref.target ? byFile.get(ref.target) : undefined
      if (
        source.module &&
        target?.module &&
        target.module !== source.module &&
        target.kind !== 'service' &&
        target.kind !== 'schema'
      )
        problems.imports.push(
          `${source.rel} imports ${target.rel}: other modules may import only *.service.ts and *.schema.ts`,
        )
    }
  }
  const verdict = (id: string, list: string[], ok: string): Check =>
    list.length
      ? { id, status: 'error', message: list.join('\n') }
      : { id, status: 'ok', message: ok }
  const count = modules.length
  checks.push(
    verdict(
      'module-files',
      problems.files,
      `${count} module${count === 1 ? '' : 's'} with the four files each`,
    ),
  )
  checks.push(
    verdict('routes-no-database', problems.database, 'no routes file touches the database'),
  )
  checks.push(
    verdict(
      'module-imports',
      problems.imports,
      "modules import only each other's service and schema files",
    ),
  )
  const cycles = findCycles(sources).map((group) =>
    group.map((f) => relative(srcDir, f)).join(' <-> '),
  )
  checks.push(
    cycles.length
      ? {
          id: 'circular-imports',
          status: 'error',
          message: cycles.map((c) => `circular import: ${c}`).join('\n'),
        }
      : { id: 'circular-imports', status: 'ok', message: 'no circular imports' },
  )
  // Loops between modules (loans imports fines, fines imports loans) without a file-level cycle
  // still tie the two together: neither can change or be split out alone. A warning, not an error:
  // it is a design smell, not a failure at run time.
  const loops = buildGraph(
    sources,
    modules.map((m) => m.name),
  ).cycles
  checks.push(
    loops.length
      ? {
          id: 'module-loops',
          status: 'warn',
          message: `${loops
            .map((loop) => `modules depend on each other: ${[...loop, loop[0]].join(' -> ')}`)
            .join(
              '\n',
            )}\nmake the dependency go one way: react with an event (emit/on), or keep the tables in one module (tmn graph shows the imports)`,
        }
      : { id: 'module-loops', status: 'ok', message: 'no loops between modules' },
  )
  return checks
}

async function versionChecks(root: string): Promise<Check[]> {
  const own = await ownPackage()
  const checks: Check[] = []
  const elysia = await installedVersion(root, 'elysia')
  const range = own.peerDependencies.elysia
  if (!elysia)
    checks.push({
      id: 'elysia-version',
      status: 'warn',
      message: 'elysia is not installed here (run bun install)',
    })
  else if (range && !Bun.semver.satisfies(elysia, range))
    checks.push({
      id: 'elysia-version',
      status: 'error',
      message: `elysia ${elysia} is installed but temenos ${own.version} needs ${range}`,
    })
  else
    checks.push({
      id: 'elysia-version',
      status: 'ok',
      message: `elysia ${elysia} (temenos needs ${range})`,
    })
  const pkgFile = join(root, 'package.json')
  const pkg = existsSync(pkgFile)
    ? (JSON.parse(await readFile(pkgFile, 'utf8')) as Record<string, Record<string, string>>)
    : {}
  // Plugins are versioned on their own (a release can be temenos 0.2.0 with plugins at 0.1.1), so
  // a plugin fits when the temenos it declares as a peer matches the one installed.
  const mismatched: string[] = []
  // The driver or SDK a plugin works on, outside the majors it was tested with (ADR-190). Bun installs
  // it without a word, so this is where an app hears of it.
  const untested: string[] = []
  let seen = 0
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) =>
    n.startsWith('@temenosjs/'),
  )) {
    const plugin = await installedPackage(root, name)
    if (!plugin?.version) continue
    seen++
    const range = plugin.peerDependencies?.temenos
    if (range && !Bun.semver.satisfies(own.version, range))
      mismatched.push(`${name} ${plugin.version} needs temenos ${range}`)
    for (const [peer, tested] of Object.entries(plugin.peerDependencies ?? {})) {
      if (peer === 'temenos' || peer === 'elysia') continue // checked above and against temenos
      const version = await installedVersion(root, peer)
      if (version && !Bun.semver.satisfies(version, tested))
        untested.push(`${name} works with ${peer} ${tested}, and ${version} is installed`)
    }
  }
  checks.push(
    mismatched.length
      ? {
          id: 'plugin-versions',
          status: 'warn',
          message: `plugins for another temenos release (temenos is ${own.version}): ${mismatched.join(', ')}. Update them together.`,
        }
      : {
          id: 'plugin-versions',
          status: 'ok',
          message: seen
            ? `${seen} official plugin${seen === 1 ? '' : 's'} fit temenos ${own.version}`
            : 'no official plugins installed',
        },
    untested.length
      ? {
          id: 'plugin-packages',
          status: 'warn',
          message: `versions the plugins were not tested with: ${untested.join('; ')}. Install one that fits, or update the plugin.`,
        }
      : {
          id: 'plugin-packages',
          status: 'ok',
          message: 'the packages behind the plugins have versions they were tested with',
        },
  )
  return checks
}

/** The plugins `package.json` lists (dependencies and devDependencies). */
async function installedPlugins(root: string): Promise<Record<string, string>> {
  const pkgFile = join(root, 'package.json')
  const pkg = existsSync(pkgFile)
    ? (JSON.parse(await readFile(pkgFile, 'utf8')) as Record<string, Record<string, string>>)
    : {}
  return { ...pkg.dependencies, ...pkg.devDependencies }
}

/**
 * Which plugin provides each contract (`Cache: 'redis'`), read from the loaded app after `/ready`
 * started its plugins. `undefined` when the app was not loaded (`--static`, or it failed to load):
 * then only `package.json` is known, which says what is installed, not what the app adds.
 */
type Providers = Record<string, string> | undefined

const QUEUES = ['pg-boss', 'bullmq', 'sqs', 'rabbitmq'] as const
const QUEUE_LABELS: Record<string, string> = {
  'pg-boss': 'pg-boss',
  bullmq: 'bullmq (Redis)',
  sqs: 'SQS',
  rabbitmq: 'RabbitMQ',
}

/** The queue plugin the app uses: the loaded app's Queue provider, else the one installed. */
function queueOf(installed: Record<string, string>, providers: Providers): string | undefined {
  if (providers) return providers.Queue
  return QUEUES.find((name) => installed[`@temenosjs/${name}`])
}

/** " (@temenosjs/x is installed, but the app did not add it with this environment ...)" or "". */
function notAdded(installed: Record<string, string>, providers: Providers, names: string[]) {
  if (!providers) return ''
  const unused = names.filter((name) => installed[`@temenosjs/${name}`])
  if (unused.length === 0) return ''
  return ` (${unused.map((n) => `@temenosjs/${n}`).join(' and ')} ${unused.length === 1 ? 'is' : 'are'} installed, but the app did not add ${unused.length === 1 ? 'it' : 'them'} with this environment: is its variable, such as REDIS_URL, set?)`
}

/**
 * Files that say where the app is deployed, with a proxy or load balancer in front. Not the
 * Dockerfile: `tmn new` writes one for every app.
 */
const DEPLOY_FILES = [
  'infra',
  'fly.toml',
  'render.yaml',
  'railway.json',
  'railway.toml',
  'app.yaml',
  '.env.production',
]

/** Every file under `path` (a file or a folder, a few levels deep at most), read as text. */
async function textsUnder(path: string, depth = 0): Promise<string[]> {
  const info = await stat(path).catch(() => undefined)
  if (!info) return []
  if (info.isFile()) return info.size < 512 * 1024 ? [await readFile(path, 'utf8')] : []
  if (depth > 3) return []
  const names = await readdir(path).catch(() => [] as string[])
  return (await Promise.all(names.map((n) => textsUnder(join(path, n), depth + 1)))).flat()
}

/**
 * Behind a proxy with `trustProxy` off, every client has the proxy's address, so the rate limit
 * puts them all in one budget (ADR-152). The app's own setting is read when it was loaded; the
 * deployment files are searched for `TRUST_PROXY`.
 */
async function proxyCheck(root: string, srcDir: string, trustProxy?: number): Promise<Check> {
  if (trustProxy)
    return {
      id: 'trust-proxy',
      status: 'ok',
      message: `the client address is read from X-Forwarded-For, behind ${trustProxy} prox${trustProxy === 1 ? 'y' : 'ies'}`,
    }
  const deploy = DEPLOY_FILES.filter((f) => existsSync(join(root, f)))
  const texts = (await Promise.all(deploy.map((f) => textsUnder(join(root, f))))).flat()
  if (texts.some((t) => /TRUST_PROXY/.test(t)))
    return {
      id: 'trust-proxy',
      status: 'ok',
      message: 'the deployment sets TRUST_PROXY, so the client address comes through the proxy',
    }
  if (trustProxy === undefined) {
    const sources = await readSources(srcDir)
    const texts = await Promise.all(sources.map((s) => readFile(s.file, 'utf8').catch(() => '')))
    if (texts.some((text) => /trustProxy/.test(text)))
      return { id: 'trust-proxy', status: 'ok', message: 'trustProxy is set in the source' }
  }
  if (deploy.length)
    return {
      id: 'trust-proxy',
      status: 'warn',
      message: `trustProxy is off and the deployment (${deploy.join(', ')}) does not set TRUST_PROXY: behind a load balancer or ingress every client gets the proxy's address and they all share one rate-limit budget. Set TRUST_PROXY=1 (the number of proxies in front) in the deployment, or createApp({ security: { trustProxy } })`,
    }
  return {
    id: 'trust-proxy',
    status: 'ok',
    message:
      "the client address is the connection's (trustProxy off); set TRUST_PROXY=1 when a proxy or load balancer sits in front",
  }
}

const LOCAL_ADDRESS = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?=[:/]|$)/i

/**
 * Better Auth builds its cookies and the links in its mails from `BETTER_AUTH_URL`. Left at the
 * development default in production, the session cookie is sent without `Secure` and reset links
 * point at localhost, with nothing failing at start. Only for an app that has `@temenosjs/better-auth`
 * and reads the variable; the deployment files are searched for the value they give it.
 */
export async function authUrlCheck(root: string, srcDir: string): Promise<Check | undefined> {
  if (!(await installedPlugins(root))['@temenosjs/better-auth']) return undefined
  const sources = await readSources(srcDir)
  const code = await Promise.all(sources.map((s) => readFile(s.file, 'utf8').catch(() => '')))
  if (!code.some((text) => /BETTER_AUTH_URL/.test(text))) return undefined
  const id = 'auth-url'
  const breaks =
    'session cookies are sent without Secure and the links in reset and verification mails point at that address. Set BETTER_AUTH_URL to the public https address of the app, such as https://library.example.com'
  const weak = (url: string) => LOCAL_ADDRESS.test(url) || /^http:/i.test(url)
  const own = process.env.BETTER_AUTH_URL
  if (process.env.NODE_ENV === 'production' && (!own || weak(own)))
    return {
      id,
      status: 'warn',
      message: `NODE_ENV is production and BETTER_AUTH_URL is ${own ? `'${own}'` : 'not set (so http://localhost:3000)'}: ${breaks}`,
    }
  const deploy = DEPLOY_FILES.filter((f) => existsSync(join(root, f)))
  if (deploy.length === 0)
    return {
      id,
      status: 'ok',
      message:
        'BETTER_AUTH_URL is the address people use; set it to the public https address when you deploy',
    }
  const texts = (await Promise.all(deploy.map((f) => textsUnder(join(root, f))))).flat()
  const given = texts.flatMap((text) =>
    [
      ...text.matchAll(
        /BETTER_AUTH_URL["']?(?:\s*[:=]\s*|\s*\n\s*value:\s*)["']?(https?:\/\/[^\s"']+)/g,
      ),
    ].map((match) => match[1] as string),
  )
  const local = given.find(weak)
  if (local)
    return {
      id,
      status: 'warn',
      message: `the deployment (${deploy.join(', ')}) sets BETTER_AUTH_URL to '${local}': in production ${breaks}`,
    }
  if (!texts.some((text) => /BETTER_AUTH_URL/.test(text)))
    return {
      id,
      status: 'warn',
      message: `the deployment (${deploy.join(', ')}) does not set BETTER_AUTH_URL, so it stays http://localhost:3000: in production ${breaks}`,
    }
  return { id, status: 'ok', message: 'the deployment sets BETTER_AUTH_URL' }
}

/**
 * Rate limits, idempotency keys and the cache live in the process's memory unless a shared cache
 * (Redis) is installed, so each instance of a scaled-out app would keep its own. With the app
 * loaded, the check reads the Cache provider it really has: a plugin added only when REDIS_URL is
 * set does not count when it is not.
 */
async function sharedStateCheck(root: string, providers?: Providers): Promise<Check> {
  const installed = await installedPlugins(root)
  const cache = providers
    ? providers.Cache
    : (['redis', 'memcached', 'cloudflare-kv'] as const).find(
        (name) => installed[`@temenosjs/${name}`],
      )
  const label = cache === 'redis' ? 'Redis' : cache === 'memcached' ? 'Memcached' : undefined
  if (label)
    return {
      id: 'shared-state',
      status: 'ok',
      message: providers
        ? `rate limits, idempotency keys and the cache are shared through ${label}`
        : `rate limits, idempotency keys and the cache are shared through ${label} when the app adds @temenosjs/${cache} (run doctor without --static to check)`,
    }
  if (cache === 'cloudflare-kv')
    return {
      id: 'shared-state',
      status: 'warn',
      message:
        'the cache is in Cloudflare KV, which has no atomic counter: rate limits and idempotency keys are still kept in memory, one copy per instance; add @temenosjs/redis or @temenosjs/memcached before running more than one',
    }
  return {
    id: 'shared-state',
    status: 'warn',
    message: `rate limits, idempotency keys and the cache are kept in memory, one copy per instance${notAdded(installed, providers, ['redis', 'memcached'])}; fine for a single instance, add @temenosjs/redis (or @temenosjs/memcached) before running more`,
  }
}

/**
 * Services the code calls that need a provider to do real work: payments and ai always (there is
 * no stand-in), search and realtime messages only work in this process's memory without one.
 */
async function providersCheck(root: string, srcDir: string, providers?: Providers): Promise<Check> {
  const installed = await installedPlugins(root)
  const has = (...names: string[]) => names.some((name) => installed[name])
  const used = { payments: false, ai: false, search: false, realtime: false }
  for (const source of await readSources(srcDir)) {
    if (source.kind === 'test') continue
    const text = await readFile(source.file, 'utf8').catch(() => '')
    if (!/from ['"]temenos['"]/.test(text)) continue
    if (
      /\b(payments\s*\.\s*(checkout|get|refund)|subscriptions\s*\.\s*(start|get|change|cancel|uncancel|manage))\s*\(/.test(
        text,
      ) &&
      /\b(payments|subscriptions)\b[^;]*from ['"]temenos['"]/.test(text)
    )
      used.payments = true
    if (/\bai\s*\.\s*(generate|stream)\s*\(/.test(text)) used.ai = true
    if (/\bsearch\s*\.\s*(query|upsert|remove)\s*\(|\b(indexOn|removeOn)\s*\(/.test(text))
      used.search = true
    if (/\brealtime\s*\.\s*(publish|stream)\s*\(/.test(text)) used.realtime = true
  }
  const errors: string[] = []
  const warnings: string[] = []
  if (
    used.payments &&
    !has(
      '@temenosjs/stripe',
      '@temenosjs/razorpay',
      '@temenosjs/paypal',
      '@temenosjs/paddle',
      '@temenosjs/mollie',
      '@temenosjs/cashfree',
      '@temenosjs/paystack',
    )
  )
    errors.push(
      "the code calls payments.* or subscriptions.* but no payments plugin is installed: run 'tmn add stripe' (or razorpay, paypal, paddle, mollie, cashfree, paystack)",
    )
  if (used.ai && !has('@temenosjs/anthropic', '@temenosjs/openai'))
    errors.push(
      "the code calls ai.* but no AI plugin is installed: run 'tmn add anthropic' or 'tmn add openai'",
    )
  if (used.search && !has('@temenosjs/meilisearch', '@temenosjs/typesense'))
    warnings.push(
      "search runs in this process's memory (lost on restart, not shared): run 'tmn add meilisearch' or 'tmn add typesense' for production",
    )
  if (used.realtime && (providers ? providers.Realtime !== 'redis' : !has('@temenosjs/redis')))
    warnings.push(
      "realtime messages are delivered inside one process: with more than one instance a browser hears only what its own instance publishes; run 'tmn add redis' to share them",
    )
  if (errors.length > 0) return { id: 'providers', status: 'error', message: errors.join('; ') }
  if (warnings.length > 0) return { id: 'providers', status: 'warn', message: warnings.join('; ') }
  return {
    id: 'providers',
    status: used.payments || used.ai || used.search || used.realtime ? 'ok' : 'skipped',
    message:
      used.payments || used.ai || used.search || used.realtime
        ? 'every service the code calls has the provider it needs'
        : 'no payments, ai, search or realtime calls in the code',
  }
}

/** The parts of the app that work differently on the database it uses, said plainly (ADR-078). */
async function databaseCheck(
  root: string,
  srcDir: string,
  database = root,
  providers?: Providers,
): Promise<Check> {
  const other = otherDatabase(root)
  if (other?.doctor) return { id: 'database', status: 'ok', message: other.doctor }
  const dialect = readDialect(database)
  if (!dialect) return { id: 'database', status: 'skipped', message: 'no database set up' }
  const installed = await installedPlugins(root)
  const queue = queueOf(installed, providers)
  const unusedQueue = notAdded(installed, providers, [...QUEUES])
  const label = DIALECT_LABELS[dialect]
  if (dialect === 'postgres')
    return {
      id: 'database',
      status: 'ok',
      message: queue
        ? `${label}: jobs go through ${QUEUE_LABELS[queue] ?? queue}; cron locks and every plugin are available`
        : `${label}: no queue plugin, so jobs run in memory${unusedQueue} (pg-boss can keep them in this database); cron locks and every plugin are available`,
    }
  const lines: string[] = []
  let status: Status = 'ok'
  const worse = (next: Status) => {
    if (next === 'error' || (next === 'warn' && status === 'ok')) status = next
  }

  // queue
  if (queue === 'pg-boss') {
    lines.push(
      `queue: pg-boss keeps its jobs in Postgres and cannot run on ${label}: use bullmq (Redis)`,
    )
    worse('error')
  } else if (queue === 'bullmq') {
    lines.push('queue: bullmq (Redis), durable')
  } else if (queue) {
    lines.push(
      `queue: ${QUEUE_LABELS[queue] ?? queue}, durable; it cannot cancel a job by key, and cron runs on a timer behind the database lock`,
    )
  } else {
    lines.push(
      `queue: none, so background jobs run in memory and are lost when the app restarts${unusedQueue}; add bullmq (Redis) to keep them`,
    )
    worse('warn')
  }

  // cron
  if (dialect === 'mysql') {
    lines.push('cron: one instance runs each occurrence (MySQL GET_LOCK)')
  } else {
    let usesCron = false
    for (const source of await readSources(srcDir))
      if (/\bcron\(/.test(await readFile(source.file, 'utf8'))) usesCron = true
    if (queue === 'bullmq') {
      lines.push('cron: scheduled through bullmq, so each occurrence runs once')
    } else if (usesCron) {
      lines.push(
        'cron: SQLite has no lock shared between processes, so every instance runs every cron job; run one instance or add bullmq',
      )
      worse('warn')
    } else {
      lines.push('cron: SQLite has no lock shared between processes (your code has no cron() yet)')
    }
    lines.push(
      'writes: on a local file, a write made while another request is inside transaction() fails with SQLITE_BUSY; do writes inside transaction()',
    )
  }
  return {
    id: 'database',
    status,
    message: `${label}:\n${lines.map((line) => `  ${line}`).join('\n')}`,
  }
}

async function migrationCheck(
  root: string,
  srcDir: string,
  offline: boolean,
  database = root,
): Promise<Check> {
  const folder = migrationsFolder({ database, srcDir })
  const other = otherDatabase(root)
  if (other)
    return {
      id: 'migrations',
      status: 'skipped',
      message: `${other.label} app: ${other.noMigrations ? 'there are no migrations' : 'migrations are not checked'}`,
    }
  if (usesPrisma(root))
    return {
      id: 'migrations',
      status: 'skipped',
      message: 'Prisma app: run `tmn db migrate` to apply migrations',
    }
  if (!existsSync(join(database, 'drizzle.config.ts')))
    return {
      id: 'migrations',
      status: 'skipped',
      message:
        database === root
          ? 'no database set up (no drizzle.config.ts). Schema in another package? Point to its folder: database in temenos.config.ts'
          : `no drizzle.config.ts in ${relative(root, database)} (database in temenos.config.ts)`,
    }
  const files = await migrationFiles(folder)
  let pending: number | undefined
  let unsure = 0
  let note = ''
  if (!offline && files.length > 0) {
    try {
      const answer = await inspectApp<{ pending: number; unsure?: number; estimated?: string }>(
        root,
        folder,
        'migrations',
        undefined,
        { TEMENOS_DATABASE_DIR: database },
      )
      pending = answer.pending
      if (answer.estimated !== undefined) {
        // the user may not read Drizzle's migrations table: judged from the tables and columns
        unsure = answer.unsure ?? 0
        note = ` (judged from the tables and columns they create: the database user may not read Drizzle's migrations table. Set MIGRATION_DATABASE_URL to the migration user's URL for an exact count)`
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      note = /permission denied|access denied|42501/i.test(reason)
        ? ` (could not check which are applied: the database user may not read Drizzle's migrations table: ${reason}. Set MIGRATION_DATABASE_URL to the migration user's URL, or grant SELECT on it)`
        : ` (could not read the applied migrations: ${reason})`
    }
  }
  // only what is still to be applied can hurt a live database; without a count, look at all of them
  const unapplied = pending === undefined ? files : files.slice(files.length - pending)
  const risky = (await scanMigrations(folder, readDialect(database) ?? 'postgres')).filter((w) =>
    unapplied.includes(w.file),
  )
  // migrations after the last one judged applied that create no table or column: cannot be told
  const surelyPending = pending === undefined ? undefined : pending - unsure
  const unsureText =
    unsure > 0
      ? `; the last ${unsure === 1 ? 'one creates' : `${unsure} create`} no table or column, so whether ${unsure === 1 ? 'it is' : 'they are'} applied cannot be told`
      : ''
  if (risky.length)
    return {
      id: 'migrations',
      status: 'warn',
      message: [
        `${risky.length} risky statement${risky.length === 1 ? '' : 's'} in ${pending === undefined ? 'the migrations' : 'pending migrations'}${note}:`,
        ...risky.map((w) => `${w.file}:${w.line} ${w.problem}`),
      ].join('\n'),
    }
  if (surelyPending && surelyPending > 0)
    return {
      id: 'migrations',
      status: 'warn',
      message: `${surelyPending} migration${surelyPending === 1 ? '' : 's'} not applied yet: run 'tmn db migrate'${unsureText}${note}`,
    }
  return {
    id: 'migrations',
    // migrations exist but whether they are applied could not be read: nothing was checked
    status: files.length > 0 && pending === undefined && note ? 'skipped' : 'ok',
    message:
      files.length === 0
        ? `no migrations yet: run 'tmn db generate' once the schema has tables${note}`
        : `${files.length} migration${files.length === 1 ? '' : 's'}${pending === 0 ? ', all applied' : ''}${unsureText}${note}`,
  }
}

export const doctorCommand: Command = {
  name: 'doctor',
  summary: 'Check the project: module rules, circular imports, versions, the app itself and /ready',
  usage: 'doctor [--static]\n  doctor --system   (in a system of services)',
  flags: {
    system: {
      type: 'boolean',
      description:
        'check the services of the workspace: boundaries, service calls, internal routes',
    },
    static: {
      type: 'boolean',
      description: 'only read the source: do not load the app or call /ready',
    },
  },
  async run(ctx) {
    if (ctx.flags.system === true) {
      const { doctorSystem } = await import('./system')
      return doctorSystem(ctx)
    }
    const project = ctx.project()
    // the app is loaded first: what it really adds with this environment decides some checks
    const appChecks: Check[] = []
    let providers: Providers
    let trustProxy: number | undefined
    if (ctx.flags.static === true) {
      appChecks.push({ id: 'app', status: 'skipped', message: '--static: the app was not loaded' })
    } else if (!existsSync(project.app)) {
      appChecks.push({
        id: 'app',
        status: 'error',
        message: `${relative(project.root, project.app)} does not exist`,
      })
    } else {
      try {
        const loaded = await inspectApp<{ routes: RouteSummary[]; trustProxy?: number }>(
          project.root,
          project.app,
          'routes',
        )
        const { routes } = loaded
        trustProxy = loaded.trustProxy ?? 0
        // a loaded app means the environment passed validation (defineEnv throws on a missing or invalid value)
        appChecks.push({
          id: 'app',
          status: 'ok',
          message: `the app loads, ${routes.filter((r) => !r.hidden).length} routes (environment valid)`,
        })
        const ready = await inspectApp<{
          status: number
          body: string
          providers?: Record<string, string>
        }>(project.root, project.app, 'ready')
        providers = ready.providers
        appChecks.push(
          ready.status === 200
            ? {
                id: 'ready',
                status: 'ok',
                message: '/ready answers 200 (database and plugins healthy)',
              }
            : ready.status === 404
              ? { id: 'ready', status: 'skipped', message: '/ready is switched off' }
              : {
                  id: 'ready',
                  status: 'error',
                  message: `/ready answers ${ready.status}: ${ready.body.slice(0, 300)}`,
                },
        )
      } catch (error) {
        appChecks.push({
          id: 'app',
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const checks: Check[] = [
      ...(await moduleChecks(project.srcDir)),
      ...(await versionChecks(project.root)),
    ]
    checks.push(await databaseCheck(project.root, project.srcDir, project.database, providers))
    checks.push(await sharedStateCheck(project.root, providers))
    checks.push(await proxyCheck(project.root, project.srcDir, trustProxy))
    const authUrl = await authUrlCheck(project.root, project.srcDir)
    if (authUrl) checks.push(authUrl)
    checks.push(await providersCheck(project.root, project.srcDir, providers))
    checks.push(
      await migrationCheck(
        project.root,
        project.srcDir,
        ctx.flags.static === true,
        project.database,
      ),
    )
    checks.push(...appChecks)
    for (const line of checkLines(checks)) ctx.print(line)
    const failed = checks.filter((c) => c.status === 'error')
    if (failed.length)
      throw new CliError(
        'DOCTOR_FAILED',
        `${failed.length} check${failed.length === 1 ? '' : 's'} failed: ${failed.map((c) => c.id).join(', ')}.`,
        1,
        { checks },
      )
    return { checks }
  },
}
