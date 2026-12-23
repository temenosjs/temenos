import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { isServiceName, urlVariable } from '../../services/names'
import type { Workspace } from '../../workspace'
import { WORKSPACE_FILE } from '../../workspace/load'
import { loadProjectConfig } from '../config'
import {
  type ContractEntry,
  commandProblems,
  compare,
  contractsPackage,
  contractUsage,
  lint,
  loadContracts,
  readSnapshot,
  SNAPSHOT_FILE,
  snapshotOf,
} from '../contracts'
import { launchEnv, readDotenvFiles } from '../dotenv'
import { CliError } from '../errors'
import { PACKAGE_RANGE } from '../range'
import type { CommandContext } from '../runner'
import { checkLines, err, out, spawnStep, steps, success } from '../ui'
import {
  addWorkspaceService,
  type FoundWorkspace,
  findWorkspaceFile,
  requireWorkspace,
} from '../workspace'
import { addedAfter, generateFiles, resolveAnswers } from './new'

const usage = (message: string) => new CliError('USAGE', message, 2)

async function emptyFolder(dir: string): Promise<void> {
  if (existsSync(dir) && (await readdir(dir)).length > 0)
    throw new CliError(
      'DIRECTORY_NOT_EMPTY',
      `${dir} already exists and is not empty. Choose another folder.`,
    )
}

async function writeAll(dir: string, files: { path: string; content: string }[]): Promise<void> {
  for (const file of files) {
    const target = join(dir, file.path)
    await mkdir(dirname(target), { recursive: true })
    // a .env holds secrets: only its owner reads it
    await writeFile(target, file.content, file.path.endsWith('.env') ? { mode: 0o600 } : {})
  }
}

async function quietly(cmd: string[], cwd: string): Promise<boolean> {
  try {
    return (await Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr: 'ignore' }).exited) === 0
  } catch {
    return false
  }
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** Every file of a new system (MICROSERVICES §2): no service yet, `tmn gen service` adds them. */
export function systemFiles(
  name: string,
  broker: 'postgres' | 'nats' = 'postgres',
  dbPort = 5432,
): { path: string; content: string }[] {
  const brokerEnv =
    broker === 'nats'
      ? 'NATS_URL=nats://localhost:4222\n'
      : `BROKER_DATABASE_URL=postgres://postgres:postgres@localhost:${dbPort}/broker\n`
  return [
    {
      path: 'package.json',
      content: json({
        name,
        private: true,
        type: 'module',
        workspaces: ['services/*', 'packages/*'],
        scripts: {
          dev: 'tmn dev --all',
          doctor: 'tmn doctor --system',
          contracts: 'tmn contracts check',
          test: "bun run --filter '*' test",
          typecheck: "bun run --filter '*' typecheck",
        },
        devDependencies: { temenos: PACKAGE_RANGE, '@types/bun': '^1.4', typescript: '^7' },
      }),
    },
    {
      path: WORKSPACE_FILE,
      content: `import { defineWorkspace } from 'temenos/workspace'

// The services of this system. 'tmn gen service <name>' adds one here with its own port.
export default defineWorkspace({
  name: '${name}',${broker === 'nats' ? "\n  broker: 'nats'," : ''}
  services: {},
})
`,
    },
    {
      path: 'packages/contracts/package.json',
      content: json({
        name: `@${name}/contracts`,
        private: true,
        type: 'module',
        exports: { '.': './src/index.ts' },
        dependencies: { temenos: PACKAGE_RANGE },
      }),
    },
    {
      path: 'packages/contracts/src/index.ts',
      content: `// What the services of ${name} share: the events and commands that cross services, each
// with a version. Never tables or services' own code: each service owns its data.
//
//   import { command, event, t } from 'temenos'
//
//   // something that happened: emit in the service that owns it, on() in any other
//   export const LoanOpened = event(
//     'loans.loan-opened',
//     t.Object({ loanId: t.String(), memberId: t.String() }),
//     { version: 1 },
//   )
//
//   // a request to one service: send() from any service, handle() in its owner only
//   export const ChargeLateFine = command(
//     'billing.charge-late-fine',
//     t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
//     { owner: 'billing', version: 1 },
//   )
//
// Never change a version in a way that breaks its consumers (remove or rename a field, change a
// type, add a required field): add version 2 next to it, with alsoAs to keep publishing v1.
// 'tmn contracts check' compares this package with contracts.json and fails on a break.
export {}
`,
    },
    {
      path: 'packages/contracts/contracts.json',
      content: json({ contracts: {} }),
    },
    { path: 'services/.gitkeep', content: '' },
    {
      path: '.env.example',
      content: `# Copy to .env. Shared by every service (tmn dev --all, and tmn commands run in a service).
# One secret for the calls between services, at least 32 characters: openssl rand -base64 32
# (without it, tmn dev --all makes a new one each time it starts)
SERVICE_SECRET=
# The port of the development Postgres on this machine (compose.yml publishes it there, and
# 'tmn gen service' writes it into each service's database address). Change it if 5432 is taken.
POSTGRES_PORT=${dbPort}
# The broker the services share (compose.yml runs it for development)
${brokerEnv}`,
    },
    {
      path: 'compose.yml',
      content: devCompose(broker),
    },
    {
      path: '.gitignore',
      content:
        'node_modules\ndist\n.env\n.env.*\n!.env.example\n!.env.test\ninfra/**/.env*\n!infra/**/.env.example\ninfra/*/secrets/*\n!infra/*/secrets/*.env.example\ndump.rdb\n*.db\n',
    },
    {
      path: 'AGENTS.md',
      content: `# ${name}: a system of Temenos JS services

Each folder in services/ is a whole Temenos JS app; its own AGENTS.md rules apply inside it.

- Services are listed in temenos.workspace.ts. Add one with 'tmn gen service <name>'.
- Call another service only through \`service<App>('<name>')\` from \`temenos/services\`, with
  \`import type { App } from '@${name}/<name>'\`. Never import another service's code or tables.
- Routes only other services may call: \`routes('/internal/...', { internal: true })\`.
- Each service owns its database. Data another service needs is asked for over HTTP.
- Events and commands between services are declared once, with a version, in packages/contracts:
  \`event(name, schema, { version: 1 })\` (emit/on) and \`command(name, schema, { owner, version: 1 })\`
  (send from any service, one handle() in its owner). Never break a version: add the next one with
  \`alsoAs\` so both are published while consumers move. After changing contracts run
  'tmn contracts check'; record compatible changes with 'tmn contracts update' and commit contracts.json.
- Run everything: 'tmn dev --all'. Check the boundaries and commands: 'tmn doctor --system'.
  Who publishes and consumes what: 'tmn contracts graph'.
`,
    },
    {
      path: 'README.md',
      content: `# ${name}

A system of Temenos JS services.

\`\`\`bash
docker compose up -d     # Postgres${broker === 'nats' ? ' and NATS' : ''} for development (port ${dbPort}, POSTGRES_PORT in .env)
bun install              # installs tmn too
bunx temenos gen service catalog
bun install
bunx temenos dev --all       # creates the databases and the first migrations, starts every service
\`\`\`
`,
    },
  ]
}

/**
 * The development infrastructure of a new system: one Postgres for every service's database and
 * the broker's (\`tmn dev --all\` creates the databases), and NATS when it is the broker.
 */
export function devCompose(broker: 'postgres' | 'nats'): string {
  return `# Development only: 'docker compose up -d'. For production, 'tmn gen infra' writes infra/compose.yml.
services:
  postgres:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: postgres
    # a database and a pool per service add up: room for several services, their tests and the broker
    command: postgres -c max_connections=300
    ports:
      # POSTGRES_PORT in .env (docker compose reads it): another port when 5432 is taken
      - "127.0.0.1:\${POSTGRES_PORT:-5432}:5432"
    volumes:
      - postgres:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 2s
      retries: 30
${
  broker === 'nats'
    ? `  nats:
    image: nats:2.12
    command: -js -sd /data
    ports:
      - "127.0.0.1:4222:4222"
    volumes:
      - nats:/data
`
    : ''
}volumes:
  postgres:
${broker === 'nats' ? '  nats:\n' : ''}`
}

/** `true` when nothing on this machine listens on `port` (it can be bound on every address). */
function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer()
    server.once('error', () => done(false))
    server.listen({ port, host: '0.0.0.0', exclusive: true }, () => server.close(() => done(true)))
  })
}

/** `from` when it is free, else the next free port within 100 above it (`from` when none is). */
export async function freePort(from: number): Promise<number> {
  for (let port = from; port < from + 100; port++) if (await portFree(port)) return port
  return from
}

/** `tmn new system <folder>` */
export async function newSystem(ctx: CommandContext, folder: string | undefined) {
  if (!folder)
    throw usage(
      "tell me where: 'tmn new system <folder>', for example 'tmn new system library-system'.",
    )
  const dir = resolve(ctx.cwd, folder)
  const name = basename(dir)
  if (!isServiceName(name))
    throw usage(
      `'${name}' is not a usable system name: lower-case letters and digits, words joined by '-' (for example 'library-system').`,
    )
  const broker = ctx.flags.broker ?? 'postgres'
  if (broker !== 'postgres' && broker !== 'nats')
    throw usage(`--broker is postgres or nats, not '${String(broker)}'.`)
  await emptyFolder(dir)
  let dbPort: number
  let movedFrom: number | undefined
  if (ctx.flags['db-port'] !== undefined) {
    dbPort = Number(ctx.flags['db-port'])
    if (!Number.isInteger(dbPort) || dbPort < 1 || dbPort > 65535)
      throw usage(
        `--db-port must be a whole number from 1 to 65535, not '${String(ctx.flags['db-port'])}'.`,
      )
  } else {
    // another Postgres on this machine (a common case) has 5432: take the next free port
    dbPort = await freePort(5432)
    if (dbPort !== 5432) movedFrom = 5432
  }
  const files = systemFiles(name, broker, dbPort)
  // a ready .env for development (ignored by git): the services share its secret and broker address
  const example = files.find((f) => f.path === '.env.example')?.content ?? ''
  files.push({
    path: '.env',
    content: example
      .replace(/^# Copy to \.env\. /, '# For development only, never committed. ')
      .replace(/^SERVICE_SECRET=$/m, `SERVICE_SECRET=${randomBytes(32).toString('base64')}`),
  })
  await writeAll(dir, files)
  let git = false
  if (ctx.flags['no-git'] !== true) {
    const inside = await quietly(['git', 'rev-parse', '--is-inside-work-tree'], dir)
    git = !inside && (await quietly(['git', 'init', '-q'], dir))
  }
  let installed = false
  if (ctx.flags.install === true)
    installed = await spawnStep('bun install', ['bun', 'install'], dir)
  const where = relative(ctx.cwd, dir) || '.'
  // tmn comes with the system's packages: install before the first tmn command
  const nextSteps = [
    ...(where === '.' ? [] : [`cd ${where}`]),
    'docker compose up -d',
    ...(installed ? [] : ['bun install']),
    'bunx temenos gen service catalog',
    'bun install',
    'bunx temenos dev --all',
  ]
  ctx.print(success(`Created the system ${name} in ${where} (${files.length} files).`))
  if (movedFrom !== undefined)
    ctx.print(
      `${out.yellow('!')} Port ${movedFrom} is taken on this machine (another Postgres?): the system's Postgres uses ${dbPort} (POSTGRES_PORT in .env).`,
    )
  ctx.print(`\n${steps('Next:', nextSteps)}`)
  return { name, dir, dbPort, files: files.map((f) => f.path), git, installed, nextSteps }
}

/**
 * A service's development `.env`: its `.env.example` without what the system's root `.env` gives
 * every service (\`SERVICE_SECRET\`, the broker's address), with a random value for each other empty
 * secret (\`JWT_SECRET\`, \`BETTER_AUTH_SECRET\`).
 */
async function serviceDotenv(dir: string): Promise<string> {
  const example = await readFile(join(dir, '.env.example'), 'utf8').catch(() => '')
  const shared = new Set(['SERVICE_SECRET', 'BROKER_DATABASE_URL', 'NATS_URL'])
  const lines: string[] = ['# For development only, never committed. Made by tmn gen service.']
  let comments: string[] = []
  for (const line of example.split('\n').slice(1)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line)
    if (!match) {
      comments.push(line)
      continue
    }
    const [, key, value] = match as unknown as [string, string, string]
    if (shared.has(key)) {
      comments = []
      continue
    }
    lines.push(...comments)
    comments = []
    lines.push(
      value === '' && key.endsWith('_SECRET')
        ? `${key}=${randomBytes(32).toString('base64')}`
        : line,
    )
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/**
 * `host:port` of the system's development Postgres: `POSTGRES_PORT` of its `.env`, else the address
 * of its broker's database, else `localhost:5432`.
 */
async function systemPostgres(root: string): Promise<string> {
  const values: Record<string, string> = {}
  for (const file of (await readDotenvFiles(root, 'development')).reverse())
    Object.assign(values, file.values)
  const port = Number(process.env.POSTGRES_PORT || values.POSTGRES_PORT)
  if (Number.isInteger(port) && port > 0 && port < 65536) return `localhost:${port}`
  try {
    const url = new URL(values.BROKER_DATABASE_URL ?? '')
    if (url.protocol.startsWith('postgres') && url.hostname)
      return `${url.hostname}:${url.port || 5432}`
  } catch {
    // no broker database: the default
  }
  return 'localhost:5432'
}

/** The next free development port: one above the highest, from 3001. */
function nextPort(workspace: Workspace): number {
  const ports = Object.values(workspace.services).map((s) => s.port)
  return ports.length ? Math.max(...ports) + 1 : 3001
}

/** `tmn gen service <name>`: a new app in services/<name>, listed in the workspace. */
export async function genService(ctx: CommandContext, name: string) {
  const found = await requireWorkspace(ctx.cwd)
  const { workspace } = found
  if (!isServiceName(name))
    throw usage(
      `'${name}' is not a service name: lower-case letters and digits, words joined by '-' (for example 'catalog' or 'late-fines').`,
    )
  if (name in workspace.services)
    throw new CliError('EXISTS', `${WORKSPACE_FILE} already has a service '${name}'.`)
  const port = typeof ctx.flags.port === 'string' ? Number(ctx.flags.port) : nextPort(workspace)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw usage(`--port must be a whole number from 1 to 65535, not '${String(ctx.flags.port)}'.`)
  const taken = Object.entries(workspace.services).find(([, s]) => s.port === port)
  if (taken) throw usage(`port ${port} is already ${taken[0]}'s. Pick another with --port.`)
  const path = `services/${name}`
  const dir = join(found.root, path)
  await emptyFolder(dir)

  const answers = await resolveAnswers(ctx)
  const files = await generateFiles(name, answers, {
    ai: false,
    service: {
      system: workspace.name,
      port,
      broker: ctx.flags['no-broker'] === true ? 'none' : (workspace.broker ?? 'postgres'),
    },
  })
  const source = await readFile(found.file, 'utf8')
  const edited = addWorkspaceService(found.file, source, name, { path, port })
  await writeAll(dir, files)
  await writeFile(found.file, edited)
  const { addPluginToNewApp } = await import('./add')
  // every service of a system talks to the others through the system's broker
  const broker = workspace.broker === 'nats' ? 'nats' : 'broker-postgres'
  const plugins = [...addedAfter(answers), ...(ctx.flags['no-broker'] === true ? [] : [broker])]
  for (const plugin of plugins) {
    try {
      await addPluginToNewApp(dir, plugin, answers.validation as 'typebox' | 'zod')
    } catch (error) {
      throw new CliError(
        'ADD_FAILED',
        `the service was created in ${dir}, but adding ${plugin} failed: run 'tmn add ${plugin}' there. ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  // the database address of the system's Postgres (POSTGRES_PORT in its .env), not always 5432
  const address = await systemPostgres(found.root)
  if (address !== 'localhost:5432')
    for (const file of ['.env.example', '.env.test']) {
      const path = join(dir, file)
      if (!existsSync(path)) continue
      const text = await readFile(path, 'utf8')
      await writeFile(path, text.replaceAll('@localhost:5432/', `@${address}/`))
    }
  // a ready .env for development (ignored by git), from the .env.example the plugins filled in
  await writeFile(join(dir, '.env'), await serviceDotenv(dir), { mode: 0o600 })
  const rel = (p: string) => relative(ctx.cwd, p) || p
  ctx.print(success(`Created the service ${name} in ${rel(dir)} (port ${port}).`))
  ctx.print(`${out.yellow('changed')}  ${rel(found.file)}`)
  const nextSteps = [
    ...(found.root === resolve(ctx.cwd) ? [] : [`cd ${rel(found.root)}`]),
    'bun install',
    'bunx temenos dev --all',
  ]
  ctx.print(`\n${steps('Next:', nextSteps)}`)
  return {
    name,
    dir,
    port,
    package: `@${workspace.name}/${name}`,
    answers,
    files: files.map((f) => f.path),
    nextSteps,
  }
}

// ---------------------------------------------------------------------------------------------
// tmn dev --all

const COLORS = [err.cyan, err.magenta, err.green, err.yellow, err.blue] as const

/** Writes a child's output line by line, each line after the service's name. */
async function prefixed(
  stream: ReadableStream<Uint8Array>,
  prefix: string,
  write: (line: string) => void,
  keep: (line: string) => boolean,
): Promise<void> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) if (keep(line)) write(`${prefix} ${line}`)
  }
  rest += decoder.decode()
  if (rest && keep(rest)) write(`${prefix} ${rest}`)
}

/**
 * The environment of every service started by `tmn dev --all`: the system's own dotenv values
 * (`SERVICE_SECRET`), each service's address as `<NAME>_URL` and, per service, `PORT` and
 * `SERVICE_NAME`. The shell wins over all of it.
 */
export async function systemEnv(
  found: FoundWorkspace,
): Promise<{ shared: Record<string, string>; generatedSecret: boolean }> {
  const shared: Record<string, string> = {}
  for (const { values } of (await readDotenvFiles(found.root, 'development')).reverse())
    Object.assign(shared, values)
  for (const [name, service] of Object.entries(found.workspace.services)) {
    shared[urlVariable(name)] ??= `http://localhost:${service.port}`
  }
  let generatedSecret = false
  if (!shared.SERVICE_SECRET && !process.env.SERVICE_SECRET) {
    shared.SERVICE_SECRET = randomBytes(32).toString('base64')
    generatedSecret = true
  }
  for (const [key, value] of Object.entries(process.env))
    if (value && key in shared) shared[key] = value
  return { shared, generatedSecret }
}

/** `tmn dev --all` or `tmn dev <service...>`: every chosen service with hot reload, one log. */
export async function devSystem(ctx: CommandContext): Promise<void> {
  const found = await requireWorkspace(ctx.cwd)
  const all = Object.keys(found.workspace.services)
  if (all.length === 0)
    throw new CliError(
      'NO_SERVICES',
      `${WORKSPACE_FILE} lists no service yet: run 'tmn gen service <name>'.`,
    )
  const chosen = ctx.flags.all === true ? all : [...ctx.args]
  for (const name of chosen)
    if (!all.includes(name))
      throw usage(`'${name}' is not a service of ${found.workspace.name}: ${all.join(', ')}.`)
  const { shared, generatedSecret } = await systemEnv(found)
  if (generatedSecret)
    ctx.log(
      `${err.yellow('!')} No SERVICE_SECRET in ${relative(ctx.cwd, join(found.root, '.env')) || '.env'}: made one for this run.`,
    )
  // local databases first: created when missing, migrations applied (--no-setup skips it)
  if (ctx.flags['no-setup'] !== true) {
    const { prepareDatabases } = await import('../dev-databases')
    for (const name of chosen) {
      const service = found.workspace.services[name] as { path: string }
      const ready = await prepareDatabases(name, join(found.root, service.path), shared)
      if (ready.created.length > 0)
        ctx.log(`${err.green('created')}  ${name}: database ${ready.created.join(', ')}`)
      if (ready.generated)
        ctx.log(
          `${err.green('wrote')}    ${name}: its first migration, ${ready.generated} (commit it with the service)`,
        )
      if (ready.applied > 0)
        ctx.log(
          `${err.green('migrated')} ${name}: ${ready.applied} migration${ready.applied === 1 ? '' : 's'}`,
        )
      for (const note of ready.notes) ctx.log(`${err.yellow('!')} ${name}: ${note}`)
    }
  }
  const grep = typeof ctx.flags.grep === 'string' ? ctx.flags.grep : undefined
  const keep = (line: string) => grep === undefined || line.includes(grep)
  const width = Math.max(...chosen.map((n) => n.length))

  const children = await Promise.all(
    chosen.map(async (name, index) => {
      const service = found.workspace.services[name] as { path: string; port: number }
      const dir = join(found.root, service.path)
      const config = await loadProjectConfig(dir)
      if (!existsSync(config.entry))
        throw new CliError(
          'NO_ENTRY',
          `${relative(ctx.cwd, config.entry)} does not exist: the file that starts ${name}.`,
        )
      const base = await launchEnv(dir)
      const env = {
        ...base,
        ...shared,
        NODE_ENV: process.env.NODE_ENV ?? 'development',
        PORT: String(service.port),
        SERVICE_NAME: name,
        // the logs reach a terminal through tmn's pipe: readable lines, coloured like tmn's own
        ...(process.stderr.isTTY &&
          !base.LOG_FORMAT &&
          !shared.LOG_FORMAT && {
            LOG_FORMAT: 'pretty',
            ...(err.enabled && { FORCE_COLOR: '1' }),
          }),
      }
      const child = Bun.spawn([process.execPath, '--watch', config.entry], {
        cwd: dir,
        env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const color = COLORS[index % COLORS.length] ?? err.cyan
      const prefix = color(`[${name.padEnd(width)}]`)
      const write = (line: string) => process.stderr.write(`${line}\n`)
      const piped = Promise.all([
        prefixed(child.stdout as ReadableStream<Uint8Array>, prefix, write, keep),
        prefixed(child.stderr as ReadableStream<Uint8Array>, prefix, write, keep),
      ])
      ctx.log(`${prefix} http://localhost:${service.port}`)
      return { name, child, piped, prefix }
    }),
  )

  let stopping = false
  const signals = (['SIGINT', 'SIGTERM'] as const).map((signal) => {
    const handler = () => {
      stopping = true
      for (const { child } of children) child.kill(signal)
    }
    process.on(signal, handler)
    return [signal, handler] as const
  })
  try {
    const codes = await Promise.all(
      children.map(async ({ child, piped, prefix }) => {
        const code = await child.exited
        await piped
        if (!stopping) ctx.log(`${prefix} exited with code ${code}`)
        return code
      }),
    )
    const failed = codes.filter((c) => c !== 0).length
    if (failed && !stopping)
      throw new CliError(
        'COMMAND_FAILED',
        `${failed} of ${children.length} services exited with an error.`,
      )
  } finally {
    for (const [signal, handler] of signals) process.off(signal, handler)
  }
}

// ---------------------------------------------------------------------------------------------
// tmn doctor --system

type Status = 'ok' | 'warn' | 'error' | 'skipped'
interface Check {
  id: string
  status: Status
  message: string
}

async function sourceFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await sourceFiles(path)))
    else if (/\.[cm]?tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) found.push(path)
  }
  return found
}

const IMPORT =
  /(?:^|[\s;])(import|export)\s+(type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g
const SERVICE_CALL = /\bservice\s*(?:<[^>]*>)?\s*\(\s*['"]([^'"]+)['"]/g
const INTERNAL = /\broutes\s*\(\s*['"]([^'"]+)['"]\s*,\s*\{[^}]*\binternal\s*:\s*true/g

const lineOf = (source: string, index: number) => source.slice(0, index).split('\n').length
/** Tables and migrations: what a service must never reach into in another service. */
const isData = (path: string) =>
  /\.schema(?:\.[cm]?tsx?)?$|[\\/](?:database|migrations)[\\/]/.test(path)

/** The contracts and commands checks of `tmn doctor --system` (ADR-113). */
async function contractChecks(found: FoundWorkspace): Promise<Check[]> {
  let dir: string
  try {
    dir = (await contractsPackage(found)).dir
  } catch {
    return [{ id: 'contracts', status: 'skipped', message: 'no packages/contracts' }]
  }
  let contracts: ContractEntry[]
  try {
    contracts = await loadContracts(found)
  } catch (error) {
    return [
      {
        id: 'contracts',
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      },
    ]
  }
  const out: Check[] = []
  const problems = lint(contracts)
  const recorded = await readSnapshot(dir)
  const breaking = recorded ? compare(recorded, snapshotOf(contracts)).breaking : []
  const errors = [
    ...problems.errors,
    ...breaking.map((c) => `${c.contract}: ${c.message} (see 'tmn contracts check')`),
  ]
  const warnings = [
    ...problems.warnings,
    ...(recorded ? [] : [`no ${SNAPSHOT_FILE} yet: run 'tmn contracts update' and commit it`]),
  ]
  const shared = contracts.filter((c) => c.version !== null).length
  out.push(
    errors.length
      ? { id: 'contracts', status: 'error', message: errors.concat(warnings).join('\n') }
      : warnings.length
        ? { id: 'contracts', status: 'warn', message: warnings.join('\n') }
        : {
            id: 'contracts',
            status: 'ok',
            message: `${shared} shared contract${shared === 1 ? '' : 's'}, none broken`,
          },
  )
  const commands = commandProblems(found, contracts, await contractUsage(found, contracts))
  const count = contracts.filter((c) => c.kind === 'command').length
  out.push(
    commands.errors.length
      ? {
          id: 'commands',
          status: 'error',
          message: commands.errors.concat(commands.warnings).join('\n'),
        }
      : commands.warnings.length
        ? { id: 'commands', status: 'warn', message: commands.warnings.join('\n') }
        : {
            id: 'commands',
            status: count ? 'ok' : 'skipped',
            message: count
              ? `each of ${count} command${count === 1 ? '' : 's'} has one handler, in its owner`
              : 'no commands',
          },
  )
  return out
}

/** `tmn doctor --system`: the boundaries between the services of the workspace. */
export async function doctorSystem(ctx: CommandContext) {
  const found = await requireWorkspace(ctx.cwd)
  const { workspace, root } = found
  const services = Object.entries(workspace.services)
  const checks: Check[] = [
    {
      id: 'workspace',
      status: services.length ? 'ok' : 'warn',
      message: services.length
        ? `${workspace.name}: ${services.map(([n, s]) => `${n} (${s.port})`).join(', ')}`
        : `${workspace.name} lists no service yet: run 'tmn gen service <name>'`,
    },
  ]
  const rel = (p: string) => relative(root, p).split(sep).join('/')
  const folderOf = new Map(services.map(([n, s]) => [n, resolve(root, s.path)]))
  const ownerOf = (file: string) =>
    [...folderOf].find(([, dir]) => file === dir || file.startsWith(dir + sep))?.[0]

  const crossErrors: string[] = []
  const crossWarnings: string[] = []
  const callErrors: string[] = []
  const inventory: string[] = []
  for (const [name, service] of services) {
    const dir = resolve(root, service.path)
    const id = `service ${name}`
    if (!existsSync(dir)) {
      checks.push({ id, status: 'error', message: `${service.path} does not exist` })
      continue
    }
    const problems: string[] = []
    const manifest = JSON.parse(
      await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}'),
    ) as { name?: string; exports?: unknown }
    const exported = manifest.exports as Record<string, unknown> | string | undefined
    const dot = typeof exported === 'string' ? exported : exported?.['.']
    if (dot !== './src/app.ts')
      problems.push(
        `package.json should export the source ("exports": { ".": "./src/app.ts" }), so other services can import its App type`,
      )
    const config = await loadProjectConfig(dir)
    const appSource = await readFile(config.app, 'utf8').catch(() => undefined)
    if (appSource === undefined) problems.push(`${rel(config.app)} does not exist`)
    else {
      if (!/service\s*:\s*\{\s*name\s*:/.test(appSource))
        problems.push(
          `${rel(config.app)} does not name the service: createApp({ service: { name: '${name}' } }) (or set SERVICE_NAME)`,
        )
      const uses = appSource.match(/\.use\(/g)?.length ?? 0
      if (uses > 60)
        problems.push(
          `${rel(config.app)} has ${uses} .use() calls on its app: above about 80 on one chain TypeScript gives up (TS2589); group modules with new Elysia().use(a).use(b)`,
        )
    }
    checks.push(
      problems.length
        ? { id, status: 'warn', message: problems.join('\n') }
        : { id, status: 'ok', message: `${service.path}, port ${service.port}` },
    )

    for (const file of await sourceFiles(dir)) {
      const source = await readFile(file, 'utf8')
      const where = (index: number) => `${rel(file)}:${lineOf(source, index)}`
      for (const match of source.matchAll(IMPORT)) {
        const typeOnly = match[2] !== undefined
        const specifier = match[3] ?? match[4] ?? ''
        let target: string | undefined
        let other: string | undefined
        if (specifier.startsWith('.')) {
          target = resolve(dirname(file), specifier)
          other = ownerOf(target)
        } else if (specifier.startsWith(`@${workspace.name}/`)) {
          const [, pkg = '', ...sub] = specifier.split('/')
          if (pkg !== 'contracts' && pkg in workspace.services) {
            other = pkg
            target = join(folderOf.get(pkg) ?? '', ...sub)
          }
        }
        if (!other || other === name || !target) continue
        if (isData(target)) {
          crossErrors.push(`${where(match.index)}: ${name} imports ${other}'s data (${specifier})`)
        } else if (!typeOnly) {
          crossWarnings.push(
            `${where(match.index)}: ${name} imports ${other}'s code (${specifier}); call it with service('${other}') or share it in packages/contracts`,
          )
        }
      }
      for (const match of source.matchAll(SERVICE_CALL)) {
        const target = match[1] ?? ''
        if (!(target in workspace.services))
          callErrors.push(`${where(match.index)}: service('${target}') is not in ${WORKSPACE_FILE}`)
        else if (target === name)
          callErrors.push(
            `${where(match.index)}: ${name} calls itself through service('${target}')`,
          )
      }
      for (const match of source.matchAll(INTERNAL))
        inventory.push(`${name}: ${match[1]} (${where(match.index)})`)
    }
  }
  checks.push(
    crossErrors.length
      ? { id: 'boundaries', status: 'error', message: crossErrors.concat(crossWarnings).join('\n') }
      : crossWarnings.length
        ? { id: 'boundaries', status: 'warn', message: crossWarnings.join('\n') }
        : {
            id: 'boundaries',
            status: services.length ? 'ok' : 'skipped',
            message: 'no service imports another service’s tables or code',
          },
  )
  checks.push(
    callErrors.length
      ? { id: 'service-calls', status: 'error', message: callErrors.join('\n') }
      : {
          id: 'service-calls',
          status: 'ok',
          message: 'every service() names a service of the workspace',
        },
  )
  checks.push({
    id: 'internal-routes',
    status: 'ok',
    message: inventory.length
      ? `${inventory.length} internal module${inventory.length === 1 ? '' : 's'}:\n${inventory.join('\n')}`
      : 'no internal routes',
  })
  checks.push(...(await contractChecks(found)))
  const secret = (await readDotenvFiles(root, 'development')).some((f) => f.values.SERVICE_SECRET)
  checks.push(
    secret || process.env.SERVICE_SECRET
      ? { id: 'service-secret', status: 'ok', message: 'SERVICE_SECRET is set for development' }
      : {
          id: 'service-secret',
          status: 'warn',
          message: `no SERVICE_SECRET in ${rel(join(root, '.env'))}: tmn dev --all makes a new one each run`,
        },
  )

  for (const line of checkLines(checks)) ctx.print(line)
  const failed = checks.filter((c) => c.status === 'error')
  if (failed.length)
    throw new CliError(
      'DOCTOR_FAILED',
      `${failed.length} check${failed.length === 1 ? '' : 's'} failed: ${failed.map((c) => c.id).join(', ')}.`,
      1,
      { checks },
    )
  return { checks, internalRoutes: inventory }
}

// ---------------------------------------------------------------------------------------------
// tmn gen infra --target compose|k8s

const INFRA_MARK = 'tmn gen infra'
const INFRA_TARGETS = ['compose', 'k8s', 'helm'] as const
type InfraTarget = (typeof INFRA_TARGETS)[number]

/** Reads one service (or app) for `tmn gen infra`: its env schema when it loads, else `.env.example`. */
async function readForInfra(
  root: string,
  name: string,
  service: { path: string; port: number },
  notes: string[],
  siblings: readonly string[] = [],
) {
  const { readInfraService } = await import('../infra')
  const { describeEnv } = await import('../describe-env')
  let declared: { name: string; required: boolean; secret: boolean }[] | undefined
  try {
    const described = await describeEnv(join(root, service.path), { nodeEnv: 'production' })
    // an app that does not start without its settings still says which ones it declares
    if (described.loaded || described.variables.length > 0)
      declared = described.variables.map((v) => ({
        name: v.name,
        required: v.required,
        secret: v.secret,
      }))
  } catch {
    // the app could not be loaded (not installed yet): its .env.example is used instead
  }
  if (!declared)
    notes.push(
      `${name}: could not load the app to read its env schema (run 'bun install'); used ${join(service.path, '.env.example')}.`,
    )
  const read = await readInfraService(root, name, service, declared, siblings)
  if (read.guessed?.length)
    notes.push(
      `${name}: ${read.guessed.join(', ')} ${read.guessed.length > 1 ? 'are' : 'is'} kept as a secret, because an address can carry a password. A value such as https://... for it in .env.example says it is a plain address.`,
    )
  if (read.migrates) {
    const dir = join(root, service.path)
    const config = await loadProjectConfig(dir)
    const { migrationsFolder } = await import('../dialect')
    const drizzle = join(migrationsFolder(config), 'meta', '_journal.json')
    if (!existsSync(drizzle) && !existsSync(join(dir, 'prisma', 'migrations')))
      notes.push(
        `${name}: no migrations yet, so its migration job would fail: run 'tmn db generate' in ${service.path === '.' ? 'the app' : service.path} first.`,
      )
  }
  return read
}

/** A Kubernetes name from a package name: `@acme/Library API` → `library-api`. */
const kubeName = (value: string) =>
  value
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'app'

/**
 * `tmn gen infra`: production files for a system of services (`--target compose`, the default
 * there, or `k8s`) or for a single app (`--target k8s`).
 */
export async function genInfra(ctx: CommandContext) {
  const target = typeof ctx.flags.target === 'string' ? ctx.flags.target : undefined
  if (target !== undefined && !(INFRA_TARGETS as readonly string[]).includes(target))
    throw usage(`--target is ${INFRA_TARGETS.map((t) => `'${t}'`).join(', ')}, not '${target}'.`)
  const inSystem = Boolean(findWorkspaceFile(ctx.cwd))
  const notes: string[] = []
  const { composeFiles, imageFiles } = await import('../infra')
  const { kubernetesFiles } = await import('../k8s')
  const { helmFiles } = await import('../helm')
  let root: string
  let files: import('../infra').InfraFile[]
  let services: import('../infra').InfraService[]
  let chosen: InfraTarget
  let edits: { path: string; add: string }[] = []

  if (inSystem || !ctx.config.file) {
    const found = await requireWorkspace(ctx.cwd)
    root = found.root
    chosen = (target ?? 'compose') as InfraTarget
    const entries = Object.entries(found.workspace.services)
    if (entries.length === 0)
      throw new CliError(
        'NO_SERVICES',
        `${WORKSPACE_FILE} lists no service yet: run 'tmn gen service <name>'.`,
      )
    services = []
    for (const [name, service] of entries)
      services.push(
        await readForInfra(
          root,
          name,
          service,
          notes,
          entries.map(([n]) => n),
        ),
      )
    const system = {
      name: found.workspace.name,
      kind: 'system',
      broker: found.workspace.broker,
    } as const
    files =
      chosen === 'compose'
        ? composeFiles(found.workspace, services)
        : [
            ...imageFiles(services.map((s) => s.path)),
            ...(chosen === 'helm'
              ? helmFiles(system, services)
              : kubernetesFiles(system, services)),
          ]
  } else {
    // a single app: Kubernetes only (its own Dockerfile already runs it anywhere Docker does)
    if (target !== 'k8s' && target !== 'helm')
      throw usage(
        "in a single app, say '--target k8s' or '--target helm' (Compose files are for systems of services; the app's Dockerfile runs it with 'docker run').",
      )
    chosen = target
    root = ctx.config.root
    if (!existsSync(join(root, 'Dockerfile')))
      throw new CliError(
        'NO_DOCKERFILE',
        "this app has no Dockerfile: the Kubernetes files deploy the image it builds. 'tmn new' writes one; see the deployment guide.",
      )
    const pkg = JSON.parse(
      await readFile(join(root, 'package.json'), 'utf8').catch(() => '{}'),
    ) as { name?: string }
    const name = kubeName(pkg.name ?? basename(root))
    services = [await readForInfra(root, name, { path: '.', port: 3000 }, notes)]
    files =
      chosen === 'helm'
        ? helmFiles({ name, kind: 'app' }, services)
        : kubernetesFiles({ name, kind: 'app' }, services)
    // the Secret values written next to the app must never be copied into its image
    const secrets = `infra/${chosen}/secrets`
    const ignore = join(root, '.dockerignore')
    if (existsSync(ignore) && !(await readFile(ignore, 'utf8')).includes(secrets))
      edits = [{ path: '.dockerignore', add: `${secrets}/\n` }]
  }

  const created: string[] = []
  const changed: string[] = []
  const skipped: string[] = []
  for (const file of files) {
    const path = join(root, file.path)
    if (existsSync(path)) {
      // yours from the start: written once, never again
      if (file.once) continue
      const current = await readFile(path, 'utf8')
      if (current === file.content) continue
      // a file you wrote yourself is never replaced; ours are written again
      if (!current.includes(INFRA_MARK) && ctx.flags.force !== true) {
        skipped.push(file.path)
        continue
      }
      changed.push(file.path)
    } else created.push(file.path)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, file.content, file.executable ? { mode: 0o755 } : undefined)
    if (file.executable) await chmod(path, 0o755)
  }
  for (const edit of edits) {
    const path = join(root, edit.path)
    const current = await readFile(path, 'utf8')
    await writeFile(path, `${current}${current.endsWith('\n') ? '' : '\n'}${edit.add}`)
    changed.push(edit.path)
  }
  const rel = (p: string) => relative(ctx.cwd, join(root, p)) || p
  for (const path of created) ctx.print(`${out.green('created')}  ${rel(path)}`)
  for (const path of changed) ctx.print(`${out.yellow('changed')}  ${rel(path)}`)
  for (const path of skipped)
    ctx.print(`${out.yellow('skipped')}  ${rel(path)} (not written by tmn; --force replaces it)`)
  for (const note of notes) ctx.log(`${err.yellow('!')} ${note}`)
  const where = relative(ctx.cwd, root)
  const nextSteps =
    chosen === 'compose'
      ? [
          ...(where ? [`cd ${where}`] : []),
          'cp infra/.env.example infra/.env   # and fill it in',
          'docker compose -f infra/compose.yml --env-file infra/.env up --build',
        ]
      : [
          ...(where ? [`cd ${where}`] : []),
          `cp infra/${chosen}/secrets/<name>.env.example infra/${chosen}/secrets/<name>.env   # each one, filled in`,
          `infra/${chosen}/build.sh <registry> <tag> --push`,
          `infra/${chosen}/deploy.sh <registry> <tag>   # migrations first, then the rollout`,
        ]
  ctx.print(`\n${steps('Next:', nextSteps)}`)
  return {
    target: chosen,
    services: services.map((s) => ({
      name: s.name,
      database: s.database,
      migrates: s.migrates,
      env: s.env.map((v) => v.name),
    })),
    created,
    changed,
    skipped,
    notes,
    nextSteps,
  }
}

// ---------------------------------------------------------------------------------------------
// tmn build --all

/** `tmn build --all`: `tmn build` in every service (or the ones named), one after another. */
export async function buildSystem(ctx: CommandContext) {
  const found = await requireWorkspace(ctx.cwd)
  const all = Object.keys(found.workspace.services)
  const chosen = ctx.flags.all === true ? all : [...ctx.args]
  for (const name of chosen)
    if (!all.includes(name))
      throw usage(`'${name}' is not a service of ${found.workspace.name}: ${all.join(', ')}.`)
  if (chosen.length === 0)
    throw new CliError(
      'NO_SERVICES',
      `${WORKSPACE_FILE} lists no service yet: run 'tmn gen service <name>'.`,
    )
  const { buildCommand } = await import('./run')
  const flags: Record<string, string | boolean | undefined> = {
    binary: ctx.flags.binary,
    target: ctx.flags.target,
  }
  const results: { service: string; ok: boolean; output?: string; error?: string }[] = []
  for (const name of chosen) {
    const service = found.workspace.services[name] as { path: string }
    const dir = join(found.root, service.path)
    const config = await loadProjectConfig(dir)
    const own: CommandContext = {
      ...ctx,
      args: [],
      flags,
      cwd: dir,
      config,
      project() {
        if (!config.file)
          throw new CliError('NO_PROJECT', `${service.path} has no temenos.config.ts.`)
        return config as typeof config & { readonly file: string }
      },
      print: () => undefined,
    }
    try {
      const built = (await buildCommand.run(own)) as { output: string; bytes: number }
      const size =
        built.bytes < 1024 * 1024
          ? `${Math.max(1, Math.round(built.bytes / 1024))} KB`
          : `${(built.bytes / 1024 / 1024).toFixed(1)} MB`
      ctx.print(
        `${out.green('built')}   ${name.padEnd(14)} ${join(service.path, built.output)} (${size})`,
      )
      results.push({ service: name, ok: true, output: join(service.path, built.output) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.print(`${out.red('failed')}  ${name.padEnd(14)} ${message}`)
      results.push({ service: name, ok: false, error: message })
    }
  }
  const failed = results.filter((r) => !r.ok)
  if (failed.length)
    throw new CliError(
      'COMMAND_FAILED',
      `${failed.length} of ${results.length} services did not build: ${failed.map((f) => f.service).join(', ')}.`,
    )
  return { services: results }
}
