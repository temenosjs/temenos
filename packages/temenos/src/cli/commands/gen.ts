import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { otherDatabase, readDialect, usesPrisma } from '../dialect'
import { CliError } from '../errors'
import { addImport, addObjectEntry, addUse, declares } from '../gen/ast'
import { camel, pascal, snake, title } from '../gen/names'
import type { Command, CommandContext } from '../runner'
import { renderTemplate, templatesRoot } from '../templates'
import { out } from '../ui'

const KINDS = [
  'module',
  'resource',
  'socket',
  'job',
  'event',
  'error',
  'guard',
  'service',
  'infra',
] as const
type Kind = (typeof KINDS)[number]

const KEBAB = /^[a-z][a-z0-9-]*$/
const EVENT = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
const CODE = /^[A-Z][A-Z0-9_]*$/

/** What a generator will do, worked out in full before anything is written. */
interface Plan {
  created: Map<string, string>
  changed: Map<string, string>
  notes: string[]
}

/** A template of `tmn gen`: the project's own copy (`tmn eject templates`) when there is one, else the packaged one. */
let projectRoot: string | undefined
const template = async (...path: string[]) => {
  const own = projectRoot ? join(projectRoot, 'templates', 'gen', ...path) : undefined
  return readFile(own && existsSync(own) ? own : join(templatesRoot(), 'gen', ...path), 'utf8')
}

/** Like `template`, but a `<folder>@<dialect>` copy of the file (made for that database) comes first. */
const dialectTemplate = async (dialect: string, folder: string, file: string) => {
  for (const base of [projectRoot, templatesRoot()]) {
    if (!base) continue
    const root = base === projectRoot ? join(base, 'templates', 'gen') : join(base, 'gen')
    for (const candidate of [join(root, `${folder}@${dialect}`, file), join(root, folder, file)])
      if (existsSync(candidate)) return readFile(candidate, 'utf8')
  }
  return template(folder, file)
}
const fill = (source: string, values: Record<string, string>, where: string) =>
  renderTemplate(source, values, where)

/** `text` as the inside of a single-quoted string in generated code: a `\\` or a line break cannot end it. */
const quoted = (text: string): string =>
  text.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replace(/\r?\n/g, '\\n')

/** The importable path of `to` as seen from the file `from` (`./modules/loans/loans.routes`). */
function importPath(from: string, to: string): string {
  const path = relative(dirname(from), to).replace(/\.ts$/, '').replaceAll('\\', '/')
  return path.startsWith('.') ? path : `./${path}`
}

async function read(path: string, plan: Plan): Promise<string> {
  return plan.changed.get(path) ?? (await readFile(path, 'utf8'))
}

function usage(message: string): CliError {
  return new CliError('USAGE', message, 2)
}

function need(ctx: CommandContext, flag: string): string {
  const value = ctx.flags[flag]
  if (typeof value !== 'string' || value === '')
    throw usage(
      `--${flag} is needed (the module this goes into), for example: tmn gen ${ctx.args[0]} <name> --${flag} loans`,
    )
  return value
}

interface ModulePaths {
  dir: string
  schema: string
  service: string
  routes: string
  test: string
}
const modulePaths = (srcDir: string, name: string): ModulePaths => {
  const dir = join(srcDir, 'modules', name)
  return {
    dir,
    schema: join(dir, `${name}.schema.ts`),
    service: join(dir, `${name}.service.ts`),
    routes: join(dir, `${name}.routes.ts`),
    test: join(dir, `${name}.test.ts`),
  }
}

function existingModule(ctx: CommandContext): { name: string; paths: ModulePaths } {
  const name = need(ctx, 'module')
  // a module is a folder of src/modules, named like one: never a path
  if (!KEBAB.test(name))
    throw usage(
      `--module is the name of a module in src/modules (lower-case words joined by '-', for example loans), not '${name}'.`,
    )
  const paths = modulePaths(ctx.project().srcDir, name)
  for (const file of [paths.schema, paths.service, paths.routes])
    if (!existsSync(file))
      throw new CliError(
        'NO_MODULE',
        `there is no module '${name}' (${relative(ctx.cwd, file)} is missing). Create it first: tmn gen module ${name}`,
      )
  return { name, paths }
}

/** The plugins that log people in: without one, a resource's routes are public (no 401 to test). */
const AUTH_PLUGINS = [
  '@temenosjs/better-auth',
  '@temenosjs/jwt',
  '@temenosjs/oauth',
  '@temenosjs/api-keys',
]

async function hasAuth(root: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    return AUTH_PLUGINS.some((name) => name in deps)
  } catch {
    return true
  }
}

async function planModule(
  ctx: CommandContext,
  plan: Plan,
  kind: 'module' | 'resource',
  name: string,
) {
  if (!KEBAB.test(name))
    throw usage(
      `'${name}' is not a usable module name: lower-case letters, digits and '-', starting with a letter (for example 'loans').`,
    )
  const config = ctx.project()
  const paths = modulePaths(config.srcDir, name)
  if (existsSync(paths.dir))
    throw new CliError('EXISTS', `${relative(ctx.cwd, paths.dir)} already exists.`)
  const values = {
    name,
    camel: camel(name),
    Pascal: pascal(name),
    title: title(name),
    table: snake(name),
    database: readDialect(config.root) ?? 'postgres',
    auth: (await hasAuth(config.root)) ? 'yes' : 'none',
  }
  const folder = kind === 'resource' ? 'resource' : 'module'
  const targets: [string, string][] = [
    ['module.schema.ts', paths.schema],
    ['module.service.ts', paths.service],
    ['module.routes.ts', paths.routes],
    ['module.test.template.ts', paths.test],
  ]
  for (const [file, target] of targets)
    plan.created.set(
      target,
      fill(await dialectTemplate(values.database, folder, file), values, `gen/${folder}/${file}`),
    )

  const app = config.app
  if (!existsSync(app))
    throw new CliError(
      'NO_APP',
      `${relative(ctx.cwd, app)} does not exist (the 'app' setting of temenos.config.ts).`,
    )
  const symbol = `${values.camel}Routes`
  let source = await read(app, plan)
  source = addUse(relative(ctx.cwd, app), source, 'app', symbol)
  source = addImport(relative(ctx.cwd, app), source, importPath(app, paths.routes), [symbol])
  plan.changed.set(app, source)

  if (kind === 'resource') {
    const other = usesPrisma(config.root) ? 'Prisma' : otherDatabase(config.root)?.label
    if (other)
      throw new CliError(
        'NOT_SUPPORTED',
        `'gen resource' writes Drizzle tables, and this app uses ${other}. Add the table yourself and use 'tmn gen module' for the routes.`,
      )
    const schemaIndex = join(config.srcDir, 'database', 'schema.ts')
    if (!existsSync(schemaIndex))
      throw new CliError(
        'NO_DATABASE',
        `${relative(ctx.cwd, schemaIndex)} does not exist: 'gen resource' needs an app with a database (tmn new --database postgres, mysql or sqlite).`,
      )
    // only the table: the module's API shapes stay out of the database schema
    await exportFromSchemaIndex(plan, schemaIndex, paths.schema, [values.camel])
    plan.notes.push(
      `Add your columns in ${relative(ctx.cwd, paths.schema)}, then create the table in the database.`,
    )
    plan.notes.push(
      values.auth === 'yes'
        ? `${relative(ctx.cwd, paths.routes)}: list and view need a login, create, update and delete the admin role. Change access to the rule you need.`
        : `${relative(ctx.cwd, paths.routes)}: every route is public (this app has no login). After 'tmn add jwt' (or another auth plugin), change access to the rule you need.`,
    )
  } else {
    // A Drizzle app finds its tables through src/database/schema.ts, which exports tables only (a
    // module's API shapes do not belong there). The module has no table yet; tmn db generate
    // refuses to run while a module's table is missing from it, so none is left out of a migration.
    const schemaIndex = join(config.srcDir, 'database', 'schema.ts')
    if (existsSync(schemaIndex) && !usesPrisma(config.root) && !otherDatabase(config.root))
      plan.notes.push(
        `A table you add to ${relative(ctx.cwd, paths.schema)} goes in ${relative(ctx.cwd, schemaIndex)} too: export { yourTable } from '${importPath(schemaIndex, paths.schema)}'. tmn db generate reminds you.`,
      )
  }
}

async function exportFromSchemaIndex(
  plan: Plan,
  schemaIndex: string,
  moduleSchema: string,
  tables: readonly string[],
) {
  const line = `export { ${tables.join(', ')} } from '${importPath(schemaIndex, moduleSchema)}'`
  const current = await read(schemaIndex, plan)
  if (!current.includes(line))
    plan.changed.set(schemaIndex, `${current.replace(/\n*$/, '')}\n${line}\n`)
}

/**
 * A live room over WebSockets: a channel in the module's schema, a `.ws()` route with rooms and
 * presence in `<name>.socket.ts` (a file of its own: socket routes go in a module without `errors`),
 * a test, and the route registered in the app. Adds to the module when it exists (ADR-136).
 */
async function planSocket(ctx: CommandContext, plan: Plan, name: string) {
  if (!KEBAB.test(name))
    throw usage(
      `'${name}' is not a usable name: lower-case letters, digits and '-', starting with a letter (for example 'book-club').`,
    )
  const config = ctx.project()
  const paths = modulePaths(config.srcDir, name)
  const socketFile = join(paths.dir, `${name}.socket.ts`)
  const testFile = join(paths.dir, `${name}.socket.test.ts`)
  if (existsSync(socketFile))
    throw new CliError('EXISTS', `${relative(ctx.cwd, socketFile)} already exists.`)
  const values = {
    name,
    camel: camel(name),
    Pascal: pascal(name),
    title: title(name),
    auth: (await hasAuth(config.root)) ? 'yes' : 'none',
  }
  const channelSymbol = `${values.camel}Messages`
  const channel = fill(await template('socket', 'channel.ts'), values, 'gen/socket/channel.ts')
  if (existsSync(paths.schema) || plan.changed.has(paths.schema)) {
    let schema = await read(paths.schema, plan)
    if (declares(schema, channelSymbol))
      throw new CliError(
        'EXISTS',
        `${relative(ctx.cwd, paths.schema)} already has '${channelSymbol}'.`,
      )
    schema = `${schema.replace(/\n*$/, '')}\n${channel}`
    schema = addImport(relative(ctx.cwd, paths.schema), schema, 'temenos', ['defineChannel', 't'])
    plan.changed.set(paths.schema, schema)
  } else {
    plan.created.set(paths.schema, `import { defineChannel, t } from 'temenos'\n${channel}`)
  }
  plan.created.set(
    socketFile,
    fill(await template('socket', 'socket.ts'), values, 'gen/socket/socket.ts'),
  )
  plan.created.set(
    testFile,
    fill(
      await template('socket', 'socket.test.template.ts'),
      values,
      'gen/socket/socket.test.template.ts',
    ),
  )
  const app = config.app
  if (!existsSync(app))
    throw new CliError(
      'NO_APP',
      `${relative(ctx.cwd, app)} does not exist (the 'app' setting of temenos.config.ts).`,
    )
  const symbol = `${values.camel}Socket`
  let source = await read(app, plan)
  source = addUse(relative(ctx.cwd, app), source, 'app', symbol)
  source = addImport(relative(ctx.cwd, app), source, importPath(app, socketFile), [symbol])
  plan.changed.set(app, source)
  plan.notes.push(
    `In the browser: import { connectSocket } from 'temenos/client'; const socket = connectSocket('/${name}/<room>/live'); socket.on('${name}-message', show); socket.send({ text })`,
  )
  plan.notes.push(
    'Several instances? tmn add redis, so every instance hears every room and shares who is online.',
  )
}

async function planJob(ctx: CommandContext, plan: Plan, name: string) {
  if (!KEBAB.test(name))
    throw usage(
      `'${name}' is not a usable job name: lower-case letters, digits and '-' (for example 'send-reminder').`,
    )
  const { name: moduleName, paths } = existingModule(ctx)
  const symbol = camel(name)
  let service = await read(paths.service, plan)
  if (declares(service, symbol))
    throw new CliError('EXISTS', `${relative(ctx.cwd, paths.service)} already has '${symbol}'.`)
  service = `${service.replace(/\n*$/, '')}\n${fill(await template('snippets', 'job.ts'), { name, camel: symbol }, 'gen/snippets/job.ts')}`
  service = addImport(relative(ctx.cwd, paths.service), service, 'temenos', ['job'])
  plan.changed.set(paths.service, service)
  let routes = await read(paths.routes, plan)
  const routesName = relative(ctx.cwd, paths.routes)
  routes = addUse(routesName, routes, `${camel(moduleName)}Routes`, symbol)
  routes = addImport(routesName, routes, importPath(paths.routes, paths.service), [symbol])
  plan.changed.set(paths.routes, routes)
}

async function planEvent(ctx: CommandContext, plan: Plan, name: string) {
  if (!EVENT.test(name))
    throw usage(
      `'${name}' is not a usable event name: lower-case words joined with '.' or '-' (for example 'loan.created').`,
    )
  const { paths } = existingModule(ctx)
  const symbol = pascal(name)
  let schema = await read(paths.schema, plan)
  if (declares(schema, symbol))
    throw new CliError('EXISTS', `${relative(ctx.cwd, paths.schema)} already has '${symbol}'.`)
  schema = `${schema.replace(/\n*$/, '')}\n${fill(await template('snippets', 'event.ts'), { name, Pascal: symbol }, 'gen/snippets/event.ts')}`
  schema = addImport(relative(ctx.cwd, paths.schema), schema, 'temenos', ['event', 't'])
  plan.changed.set(paths.schema, schema)
}

async function planError(ctx: CommandContext, plan: Plan, code: string) {
  if (!CODE.test(code))
    throw usage(
      `'${code}' is not a usable error code: UPPER_CASE words joined with '_' (for example 'LIMIT_REACHED').`,
    )
  const { name, paths } = existingModule(ctx)
  const status = typeof ctx.flags.status === 'string' ? Number(ctx.flags.status) : 400
  if (!Number.isInteger(status) || status < 400 || status > 599)
    throw usage('--status must be an HTTP error status such as 404 or 409.')
  const words = code.toLowerCase().split('_').join(' ')
  const message =
    typeof ctx.flags.message === 'string'
      ? ctx.flags.message
      : words.charAt(0).toUpperCase() + words.slice(1)
  const map = `${pascal(name)}Error`
  const file = relative(ctx.cwd, paths.schema)
  let schema = await read(paths.schema, plan)
  if (declares(schema, map)) {
    schema = addObjectEntry(file, schema, map, code, `[${status}, '${quoted(message)}']`)
  } else {
    const snippet = fill(
      await template('snippets', 'errors.ts'),
      {
        Module: pascal(name),
        code,
        status: String(status),
        message: quoted(message),
      },
      'gen/snippets/errors.ts',
    )
    schema = `${schema.replace(/\n*$/, '')}\n${snippet}`
    plan.notes.push(
      `Document these errors on the module's routes: routes('/${name}', { errors: ${map} }).`,
    )
  }
  schema = addImport(file, schema, 'temenos', ['errors'])
  plan.changed.set(paths.schema, schema)
}

async function planGuard(ctx: CommandContext, plan: Plan, name: string) {
  if (!KEBAB.test(name))
    throw usage(
      `'${name}' is not a usable guard name: lower-case letters, digits and '-' (for example 'owns-loan').`,
    )
  const dir = join(ctx.project().srcDir, 'common', 'guards')
  const file = join(dir, `${name}.ts`)
  const test = join(dir, `${name}.test.ts`)
  if (existsSync(file)) throw new CliError('EXISTS', `${relative(ctx.cwd, file)} already exists.`)
  const values = { name, camel: camel(name) }
  plan.created.set(file, fill(await template('guard', 'guard.ts'), values, 'gen/guard/guard.ts'))
  plan.created.set(
    test,
    fill(
      await template('guard', 'guard.test.template.ts'),
      values,
      'gen/guard/guard.test.template.ts',
    ),
  )
}

export const genCommand: Command = {
  name: 'gen',
  summary: 'Generate a module, resource, socket, job, event, error, guard, service or infra files',
  usage:
    'gen <module|resource> <name>\n' +
    '    gen socket <name>   (a live room over WebSockets: rooms, presence, a test)\n' +
    '    gen <job|event> <name> --module <module>\n' +
    '    gen error <CODE> --module <module> [--status 409] [--message "..."]\n' +
    '    gen guard <name>\n' +
    '    gen service <name> [--port <port>] [--no-broker] [the database, auth, queue, cache, mail, validation flags of tmn new]\n' +
    '    gen infra [--target compose|k8s|helm] [--force]   (compose in a system; k8s or helm in a system or an app)',
  flags: {
    module: { type: 'string', description: 'the module a job, event or error goes into' },
    status: { type: 'string', description: 'HTTP status of an error (default 400)' },
    message: { type: 'string', description: 'message of an error (default: made from the code)' },
    port: {
      type: 'string',
      description: 'service: its development port (default: the next free one)',
    },
    database: { type: 'string', description: 'service: as tmn new --database' },
    'no-broker': {
      type: 'boolean',
      description:
        "service: do not add the system's broker plugin (a service with no events or commands)",
    },
    auth: { type: 'string', description: 'service: as tmn new --auth' },
    queue: { type: 'string', description: 'service: as tmn new --queue' },
    cache: { type: 'string', description: 'service: as tmn new --cache' },
    mail: { type: 'string', description: 'service: as tmn new --mail' },
    validation: { type: 'string', description: 'service: as tmn new --validation' },
    docs: { type: 'boolean', description: 'service: serve the API reference (default)' },
    'no-docs': { type: 'boolean', description: 'service: do not serve the API reference' },
    target: {
      type: 'string',
      description:
        "infra: 'compose' (default in a system), 'k8s' (Kubernetes, kustomize) or 'helm' (a Helm chart)",
    },
    force: {
      type: 'boolean',
      description: 'infra: also replace files that tmn did not write',
    },
  },
  async run(ctx) {
    projectRoot = ctx.config.file ? ctx.config.root : undefined
    const kind = ctx.args[0] as Kind | undefined
    const name = ctx.args[1]
    if (!kind || !(KINDS as readonly string[]).includes(kind))
      throw usage(`say what to generate: tmn gen <${KINDS.join('|')}> <name>.`)
    if (kind === 'infra') {
      const { genInfra } = await import('./system')
      return genInfra(ctx)
    }
    if (!name) throw usage(`give it a name: tmn gen ${kind} <name>.`)
    if (kind === 'service') {
      const { genService } = await import('./system')
      return genService(ctx, name)
    }
    const plan: Plan = { created: new Map(), changed: new Map(), notes: [] }
    if (kind === 'module' || kind === 'resource') await planModule(ctx, plan, kind, name)
    else if (kind === 'socket') await planSocket(ctx, plan, name)
    else if (kind === 'job') await planJob(ctx, plan, name)
    else if (kind === 'event') await planEvent(ctx, plan, name)
    else if (kind === 'error') await planError(ctx, plan, name)
    else await planGuard(ctx, plan, name)

    // everything was worked out and nothing refused: now write
    for (const [path, content] of [...plan.created, ...plan.changed]) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content)
    }
    const rel = (path: string) => relative(ctx.cwd, path) || path
    const created = [...plan.created.keys()].map(rel)
    const changed = [...plan.changed.keys()].map(rel)
    for (const path of created) ctx.print(`${out.green('created')}  ${path}`)
    for (const path of changed) ctx.print(`${out.yellow('changed')}  ${path}`)
    for (const note of plan.notes) ctx.print(`\n${out.commands(note)}`)
    return { kind, name, created, changed, notes: plan.notes }
  },
}
