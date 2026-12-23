import { existsSync, watch } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { KITS, type Kit, OTHER } from '../client-kits'
import { clientTypes, writeClientTypes } from '../client-types'
import type { ResolvedProjectConfig } from '../config'
import { readDotenv } from '../dotenv'
import { CliError } from '../errors'
import { addClient } from '../gen/ast'
import type { Command, CommandContext } from '../runner'
import { err, out, steps, success } from '../ui'

type Pkg = Record<string, Record<string, string> | undefined>

async function readPkg(dir: string): Promise<Pkg | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Pkg
  } catch {
    return undefined
  }
}

const allDeps = (pkg: Pkg | undefined) => ({ ...pkg?.dependencies, ...pkg?.devDependencies })

/** What the site imports; the same ranges as the API, so both sides agree. */
const NEEDED = { temenos: '^1', '@elysiajs/eden': '^1.4', elysia: '^1.4' } as const

/** The port the API listens on in development: its own `.env`, else the example it was made with. */
async function apiPort(root: string): Promise<number> {
  for (const file of ['.env.local', '.env', '.env.example']) {
    const port = Number((await readDotenv(join(root, file)).catch(() => ({}) as never)).PORT)
    if (Number.isInteger(port) && port > 0) return port
  }
  return 3000
}

function installCommand(dir: string): string {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, 'bun.lock')) || existsSync(join(at, 'bun.lockb'))) return 'bun install'
    if (existsSync(join(at, 'pnpm-lock.yaml'))) return 'pnpm install'
    if (existsSync(join(at, 'yarn.lock'))) return 'yarn install'
    if (existsSync(join(at, 'package-lock.json'))) return 'npm install'
    if (dirname(at) === at) return 'bun install'
  }
}

function findKit(asked: unknown, deps: Record<string, string>): Kit {
  if (typeof asked === 'string') {
    const kit = [...KITS, OTHER].find((k) => k.id === asked)
    if (!kit)
      throw new CliError(
        'USAGE',
        `there is no kit '${asked}'. Use one of: ${[...KITS, OTHER].map((k) => k.id).join(', ')}.`,
        2,
      )
    return kit
  }
  return KITS.find((kit) => kit.packages.some((name) => name in deps)) ?? OTHER
}

/** `React Router: route('api/*', …)` in `app/routes.ts`, when the file has the usual shape. */
export function addReactRoute(source: string): string | undefined {
  if (source.includes('api.$')) return source
  const imports = source.match(/import\s*\{([^}]*)\}\s*from\s*(['"])@react-router\/dev\/routes\2/)
  const list = source.match(/export default \[/)
  if (!imports || list?.index === undefined) return undefined
  const q = imports[2]
  const route = `route(${q}api/*${q}, ${q}routes/api.$.ts${q}),`
  const withRoute = source.replace(/export default \[(\s*)/, (_, space: string) =>
    space.includes('\n') ? `export default [${space}${route}${space}` : `export default [${route} `,
  )
  const names = (imports[1] ?? '').split(',').map((name) => name.trim())
  if (names.includes('route')) return withRoute
  return withRoute.replace(imports[0], () =>
    imports[0].replace(/\s*,?\s*\}/, (end) => `, route${end.replace(',', '')}`),
  )
}

async function setUp(ctx: CommandContext, folder: string) {
  const project = ctx.project()
  const dir = resolve(ctx.cwd, folder)
  const rel = (path: string) => relative(ctx.cwd, path) || path
  if (dir === project.root)
    throw new CliError('USAGE', 'give the folder of the site, not of the API: tmn client ../web', 2)
  const pkg = await readPkg(dir)
  if (!pkg)
    throw new CliError(
      'NO_SITE',
      `there is no package.json in ${rel(dir)}. Create the site first with its own command (such as bun create next-app ${folder}), then run tmn client ${folder} again.`,
    )
  const deps = allDeps(pkg)
  const kit = findKit(ctx.flags.kit, deps)
  const api = await readPkg(project.root)
  const betterAuth = '@temenosjs/better-auth' in allDeps(api)
  const port = await apiPort(project.root)
  const plan = kit.plan({
    dir,
    devUrl: port === 3000 ? undefined : `http://localhost:${port}`,
    keep: betterAuth ? ['/api/auth'] : [],
  })

  // read first: nothing is written when the routes cannot be read
  const types = await clientTypes(project.root, project.app)
  const configPath = relative(project.root, join(dir, plan.types)).replaceAll('\\', '/')
  const config = await readFile(project.file, 'utf8')
  const nextConfig = addClient(
    project.file,
    config,
    configPath.startsWith('.') ? configPath : `./${configPath}`,
  )

  const created: string[] = []
  const changed: string[] = []
  const kept: string[] = []
  const write = async (path: string, content: string, list: string[]) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
    list.push(rel(path))
  }
  const typesFile = join(dir, plan.types)
  await write(typesFile, types.source, existsSync(typesFile) ? changed : created)
  for (const file of plan.files) {
    const path = join(dir, file.path)
    if (!existsSync(path)) await write(path, file.content, created)
    else if ((await readFile(path, 'utf8')) !== file.content) {
      if (ctx.flags.force === true) await write(path, file.content, changed)
      else kept.push(rel(path))
    }
  }

  const missing = Object.keys(NEEDED).filter((name) => !(name in deps))
  if (missing.length > 0) {
    const apiDeps = allDeps(api)
    const text = await readFile(join(dir, 'package.json'), 'utf8')
    const next = JSON.parse(text) as Pkg
    const all: Record<string, string> = { ...next.dependencies }
    for (const name of missing) {
      const range = apiDeps[name]
      // a path or workspace range of the API means nothing in another folder
      all[name] = range && /^[\^~\d>=<]/.test(range) ? range : NEEDED[name as keyof typeof NEEDED]
    }
    next.dependencies = Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)))
    const space = text.match(/^\{\s*?\n([ \t]+)/)?.[1] ?? '  '
    await write(join(dir, 'package.json'), `${JSON.stringify(next, null, space)}\n`, changed)
  }
  if (nextConfig !== config) await write(project.file, nextConfig, changed)

  const notes = [...plan.notes]
  if (kit.id === 'react-router') {
    const routes = join(dir, 'app', 'routes.ts')
    const source = await readFile(routes, 'utf8').catch(() => undefined)
    const next = source === undefined ? undefined : addReactRoute(source)
    if (next !== undefined) {
      if (next !== source) await write(routes, next, changed)
      notes.length = 0
    }
  }
  if (betterAuth)
    notes.push(
      `Better Auth checks the address people use, which is now the site's. In the API's .env set BETTER_AUTH_URL to it (in development http://localhost:${kit.port === port ? port + 1 : kit.port || 3001}).`,
    )
  if (kit.port === port)
    notes.push(
      `${kit.label} and the API both use port ${port}. Start the API first: the site then takes the next free port. Or give the API another one (PORT in its .env) and pass it as devUrl in the files above.`,
    )

  for (const path of created) ctx.print(`${out.green('created')}  ${path}`)
  for (const path of changed) ctx.print(`${out.yellow('changed')}  ${path}`)
  for (const path of kept)
    ctx.print(`${out.dim('kept')}     ${path}  (yours differs; --force replaces it)`)
  const nextSteps = [
    ...(missing.length > 0 ? [`cd ${folder}`, installCommand(dir)] : []),
    'in production, set API_URL on the server that runs the site   # such as http://api:3000',
    "and TRUST_PROXY=1 on the API   # rate limits then count each visitor, not the site's server",
    'and TRUST_PROXY=1 on the site when a CDN or load balancer is in front of it   # it then tells the API who the visitor is',
  ]
  ctx.print(
    `\n${success(`${kit.label}: ${rel(dir)} is connected to the API.`)}\n\n${steps('Next:', nextSteps)}`,
  )
  const route = types.source.match(/\n {4}(\w+): \{\n {6}get: /)?.[1] ?? 'books'
  const example = plan.example.replaceAll('<route>', route)
  ctx.print(`\nCall it:\n\n${example.replace(/^/gm, '  ')}`)
  for (const note of notes) ctx.print(`\n${note}`)
  for (const problem of types.problems) ctx.log(problem)
  return {
    kit: kit.id,
    created,
    changed,
    kept,
    notes,
    nextSteps,
    example,
    problems: types.problems,
  }
}

export const clientCommand: Command = {
  name: 'client',
  summary: 'Connect a site (Next.js, TanStack Start, Astro, ...) to the API, with typed calls',
  usage: 'client <folder of the site> [--kit <name>] [--force]\n  client [--out <file>] [--check]',
  flags: {
    kit: {
      type: 'string',
      description: `the kit, when its package.json does not tell: ${KITS.map((k) => k.id).join(', ')}, other`,
    },
    force: {
      type: 'boolean',
      description: 'also replace files that were changed or not written by tmn',
    },
    out: {
      type: 'string',
      description: 'write only the types, to this file (for a site in another repository)',
    },
    check: {
      type: 'boolean',
      description: "write nothing; fail when a site's types are out of date (for CI)",
    },
  },
  async run(ctx) {
    const project = ctx.project()
    if (!existsSync(project.app))
      throw new CliError(
        'NO_APP',
        `${relative(project.root, project.app)} does not exist. Set 'app' in temenos.config.ts to the file that exports the app.`,
      )
    const folder = ctx.args[0]
    if (folder !== undefined) {
      if (ctx.flags.out !== undefined || ctx.flags.check === true)
        throw new CliError('USAGE', '--out and --check are for tmn client without a folder.', 2)
      return setUp(ctx, folder)
    }
    const files =
      typeof ctx.flags.out === 'string' ? [resolve(ctx.cwd, ctx.flags.out)] : project.clients
    if (files.length === 0)
      throw new CliError(
        'USAGE',
        'no site uses this API yet. Connect one with tmn client <folder>, or write only the types with --out <file>.',
        2,
      )
    const { source, problems } = await clientTypes(project.root, project.app)
    const check = ctx.flags.check === true
    if (typeof ctx.flags.out === 'string' && !check)
      await mkdir(dirname(files[0] as string), { recursive: true })
    const { changed, missing } = await writeClientTypes(source, files, check)
    const rel = (path: string) => relative(ctx.cwd, path)
    for (const problem of problems) ctx.log(problem)
    if (check && changed.length > 0)
      throw new CliError(
        'CLIENT_OUTDATED',
        `${changed.map(rel).join(', ')} ${changed.length === 1 ? 'does' : 'do'} not match the API's routes. Run: tmn client`,
      )
    for (const path of changed) ctx.print(`${out.yellow('changed')}  ${rel(path)}`)
    for (const path of missing) ctx.log(`${rel(path)}: its folder is not here; skipped.`)
    if (changed.length === 0) ctx.print(success("The sites' types match the API."))
    return { changed: changed.map(rel), missing: missing.map(rel), problems }
  },
}

/**
 * `tmn dev`: writes the sites' types now and after each change of the source. The compiler runs
 * once at a time, and an app that does not compile yet keeps the last good types.
 */
export function watchClients(
  config: ResolvedProjectConfig,
  log: (text: string) => void,
): () => void {
  if (config.clients.length === 0) return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let again = false
  let stopped = false
  let lastError = ''
  const say = (text: string) => log(`${err.magenta('[client]')} ${text}`)
  const update = async () => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      const { source } = await clientTypes(config.root, config.app)
      if (stopped) return
      const { changed } = await writeClientTypes(source, config.clients)
      if (changed.length > 0)
        say(`updated ${changed.map((path) => relative(config.root, path)).join(', ')}`)
      lastError = ''
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message !== lastError) say(`types not updated: ${message}`)
      lastError = message
    } finally {
      running = false
      if (again && !stopped) {
        again = false
        void update()
      }
    }
  }
  const watcher = watch(config.srcDir, { recursive: true }, (_event, file) => {
    if (typeof file === 'string' && !/\.tsx?$/.test(file)) return
    clearTimeout(timer)
    timer = setTimeout(() => void update(), 200)
  })
  void update()
  return () => {
    stopped = true
    clearTimeout(timer)
    watcher.close()
  }
}
