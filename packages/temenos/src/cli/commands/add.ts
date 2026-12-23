import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { checkSkillsState, hasKit, installPluginSkills, removePluginSkills } from '../ai-kit'
import { DIALECTS, type Dialect, prismaVersion, readDialect } from '../dialect'
import { CliError } from '../errors'
import {
  addImport,
  addObjectEntry,
  addTool,
  addUse,
  hasUse,
  removeImport,
  removeObjectEntry,
  removeTool,
  removeUse,
} from '../gen/ast'
import { findPlugin, findTool, PLUGINS, type PluginSpec, TOOLS, type ToolSpec } from '../plugins'
import type { Command, CommandContext } from '../runner'
import { readTemplate, templatesRoot } from '../templates'
import { note, out, spawnStep, success } from '../ui'

/** One line of the preview: the file and what happens to it. */
interface Change {
  file: string
  change: string
}

/** Everything `add` or `remove` will do, worked out before anything is written. */
interface PluginPlan {
  action: 'add' | 'remove'
  spec: PluginSpec
  writes: Map<string, string>
  changes: Change[]
  notes: string[]
}

const usage = (message: string) => new CliError('USAGE', message, 2)

function importPath(from: string, to: string): string {
  const path = relative(dirname(from), to).replace(/\.ts$/, '').replaceAll('\\', '/')
  return path.startsWith('.') ? path : `./${path}`
}

async function listSources(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await listSources(path)))
    else if (/\.(ts|tsx)$/.test(entry.name)) found.push(path)
  }
  return found
}

interface Project {
  root: string
  app: string
  srcDir: string
  envFile: string
  envExample: string
  packageJson: string
}

function projectOf(ctx: CommandContext): Project {
  const config = ctx.project()
  const packageJson = join(config.root, 'package.json')
  if (!existsSync(packageJson))
    throw new CliError(
      'NO_PACKAGE',
      `${packageJson} does not exist: run this inside an app with a package.json.`,
    )
  if (!existsSync(config.app))
    throw new CliError(
      'NO_APP',
      `${relative(ctx.cwd, config.app)} does not exist (the 'app' setting of temenos.config.ts).`,
    )
  return {
    root: config.root,
    app: config.app,
    srcDir: config.srcDir,
    envFile: join(config.srcDir, 'config', 'env.ts'),
    envExample: join(config.root, '.env.example'),
    packageJson,
  }
}

/** A comment that names the webhook address, for the second Payments provider of an app. */
const ownWebhook = (spec: PluginSpec, comment: string) =>
  comment.replace('/payments/webhook', `/payments/${spec.name}/webhook`)

const GUIDE = 'https://temenosjs.github.io/temenos/guides/better-auth-databases'

/** Which catalogue plugins the app already `.use()`s. */
function wiredPlugins(app: string, source: string): PluginSpec[] {
  return PLUGINS.filter((p) => hasUse(app, source, 'app', p.call))
}

/** Example `DATABASE_URL` per database, for `.env.example` (the spec holds the Postgres one). */
const DATABASE_URL_EXAMPLES: Readonly<Record<Dialect, string>> = {
  postgres: 'postgres://postgres:postgres@localhost:5432/{dbname}',
  mysql: 'mysql://root:password@localhost:3306/{dbname}',
  sqlite: 'file:./{dbname}.db',
}

/** The database a plugin is being added to: `--database` for drizzle, else what the project already uses. */
function dialectFor(ctx: CommandContext, spec: PluginSpec, root: string): Dialect {
  const given = ctx.flags.database
  if (given !== undefined && spec.name !== 'drizzle')
    throw new CliError('USAGE', '--database is for `tmn add drizzle` only.', 2)
  if (typeof given === 'string') {
    if (!(DIALECTS as readonly string[]).includes(given))
      throw new CliError(
        'USAGE',
        `--database must be one of ${DIALECTS.join(', ')}, not '${given}'.`,
        2,
      )
    return given as Dialect
  }
  return readDialect(root) ?? 'postgres'
}

/** Where a plugin's function is imported from: the drizzle plugin has one entry point per database. */
const sourceFor = (spec: PluginSpec, dialect: Dialect): string =>
  spec.name === 'drizzle' && dialect !== 'postgres' ? `${spec.package}/${dialect}` : spec.package

function editPackage(
  source: string,
  edit: (dependencies: Record<string, string>, devDependencies: Record<string, string>) => void,
): string {
  const json = JSON.parse(source) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const dependencies = { ...(json.dependencies ?? {}) }
  const devDependencies = { ...(json.devDependencies ?? {}) }
  edit(dependencies, devDependencies)
  const sort = (o: Record<string, string>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
  json.dependencies = sort(dependencies)
  if (Object.keys(devDependencies).length > 0 || json.devDependencies)
    json.devDependencies = sort(devDependencies)
  return `${JSON.stringify(json, null, 2)}\n`
}

const lineName = (line: string) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1]

/** Routes files whose `resource()` is public for every operation (`tmn gen resource` without auth). */
async function publicResources(srcDir: string): Promise<string[]> {
  const modules = join(srcDir, 'modules')
  if (!existsSync(modules)) return []
  const found: string[] = []
  for (const name of await readdir(modules)) {
    const file = join(modules, name, `${name}.routes.ts`)
    if (!existsSync(file)) continue
    const text = await readFile(file, 'utf8')
    if (/resource\(/.test(text) && /list: 'public'.*create: 'public'/.test(text)) found.push(file)
  }
  return found
}

/** Whether `name` is one of the plugins `spec` builds on. */
const buildsOn = (spec: PluginSpec, name: string) =>
  spec.needs?.includes(name) || spec.on?.[name] !== undefined

/** The spec as it is in this app: other files when the database is not Drizzle's. */
function specFor(spec: PluginSpec, wired: readonly PluginSpec[], root: string) {
  const database = wired.find((w) => w.provides === 'Database')?.name
  const newest = database === undefined ? undefined : spec.on?.[database]
  const on = (prismaVersion(root) === 7 && newest?.prisma7) || newest
  if (!on) return { spec, prismaModels: undefined }
  const { schemaExport: _, ...rest } = spec
  return {
    spec: {
      ...rest,
      templates: on.templates,
      notes: [...(on.notes ?? []), ...(spec.notes ?? [])],
    } satisfies PluginSpec,
    prismaModels: on.prismaModels,
  }
}

const modelsIn = (source: string) =>
  [...source.matchAll(/^\s*model\s+(\w+)/gm)].map((m) => m[1] as string)

async function planAdd(ctx: CommandContext, asked: PluginSpec): Promise<PluginPlan> {
  const p = projectOf(ctx)
  const rel = (path: string) => relative(ctx.cwd, path)
  let spec = asked
  const plan: PluginPlan = { action: 'add', spec, writes: new Map(), changes: [], notes: [] }
  let app = await readFile(p.app, 'utf8')
  const wired = wiredPlugins(rel(p.app), app)
  if (wired.some((w) => w.name === spec.name))
    throw new CliError('ALREADY_ADDED', `${spec.name} is already used in ${rel(p.app)}.`)
  const others = Object.keys(spec.on ?? {})
  for (const need of spec.needs ?? []) {
    if (wired.some((w) => w.name === need || (need === 'drizzle' && others.includes(w.name))))
      continue
    if (need !== 'drizzle' || others.length === 0)
      throw new CliError('NEEDS_PLUGIN', `${spec.name} needs ${need}: run 'tmn add ${need}' first.`)
    throw new CliError(
      'NEEDS_PLUGIN',
      `${spec.name} needs a database (${[need, ...others].join(', ')}): run 'tmn add ${need}', or one of the others, first.`,
    )
  }
  const here = specFor(spec, wired, p.root)
  spec = here.spec
  plan.spec = spec
  const dialect = dialectFor(ctx, spec, p.root)
  if (spec.name === 'pg-boss' && dialect !== 'postgres')
    throw new CliError(
      'NEEDS_POSTGRES',
      `pg-boss keeps its jobs in Postgres, and this app uses ${dialect}. Use 'tmn add bullmq' (Redis) instead.`,
    )
  // an app may sign people in more than one way (ADR-131) and charge through more than one provider
  // (ADR-156): Auth and Payments providers join each other
  const several = spec.provides === 'Auth' || spec.provides === 'Payments'
  const taken = several ? undefined : wired.find((w) => w.provides === spec.provides)
  if (taken)
    throw new CliError(
      'CONFLICT',
      `${spec.provides} is already provided by ${taken.name}, and there is one provider per contract. Run 'tmn remove ${taken.name}' first.`,
    )

  // a second Payments provider hears its webhooks at an address of its own
  const second = spec.provides === 'Payments' && wired.some((w) => w.provides === 'Payments')
  const use = second ? `${spec.call}({ prefix: '/payments/${spec.name}' })` : spec.use
  if (second)
    plan.notes.push(
      `The app now has two Payments providers, so say which one in every call: payments.checkout({ ..., provider: '${spec.name}' }). ${spec.name} sends its webhooks to POST /payments/${spec.name}/webhook.`,
    )

  // package.json
  const pkgSource = await readFile(p.packageJson, 'utf8')
  const pkgName = (JSON.parse(pkgSource) as { name?: string }).name ?? 'app'
  const dbname = pkgName.replace(/^@[^/]+\//, '').replaceAll('-', '_')
  const edited = editPackage(pkgSource, (dependencies, devDependencies) => {
    for (const [name, range] of Object.entries(spec.dependencies)) dependencies[name] ??= range
    if (spec.name === 'drizzle' && dialect === 'mysql') dependencies.mysql2 ??= '^3'
    for (const [name, range] of Object.entries(spec.devDependencies ?? {}))
      devDependencies[name] ??= range
  })
  if (edited !== pkgSource) {
    plan.writes.set(p.packageJson, edited)
    plan.changes.push({
      file: 'package.json',
      change: `add ${Object.entries({ ...spec.dependencies, ...spec.devDependencies })
        .map(([n, r]) => `${n} ${r}`)
        .join(', ')}`,
    })
  }

  // src/app.ts
  const appName = rel(p.app)
  const source = sourceFor(spec, dialect)
  app = addImport(appName, app, source, [spec.call])
  for (const extra of spec.imports ?? [])
    app = addImport(
      appName,
      app,
      extra.local ? importPath(p.app, join(p.srcDir, extra.from)) : extra.from,
      extra.names,
    )
  app = addUse(appName, app, 'app', use, spec.position)
  plan.writes.set(p.app, app)
  plan.changes.push({
    file: appName,
    change: `import { ${spec.call} } from '${source}' and .use(${use})`,
  })

  // src/config/env.ts
  if (spec.appEnv?.length) {
    if (!existsSync(p.envFile))
      throw new CliError(
        'NO_ENV',
        `${rel(p.envFile)} does not exist. ${spec.name} needs ${spec.appEnv.map((e) => e.name).join(', ')} in it.`,
      )
    let env = await readFile(p.envFile, 'utf8')
    const added: string[] = []
    for (const entry of spec.appEnv) {
      try {
        env = addObjectEntry(rel(p.envFile), env, 'env', entry.name, entry.schema)
        added.push(entry.name)
      } catch (error) {
        if (!(error instanceof CliError) || error.code !== 'EXISTS') throw error
      }
    }
    if (added.length) {
      env = addImport(rel(p.envFile), env, 'temenos', ['t'])
      plan.writes.set(p.envFile, env)
      plan.changes.push({ file: rel(p.envFile), change: `add ${added.join(', ')}` })
    }
  }

  // .env.example
  const lines = [
    ...(spec.appEnv ?? []).map(
      (e) =>
        `${e.name}=${(e.name === 'DATABASE_URL' ? DATABASE_URL_EXAMPLES[dialect] : e.example).replaceAll('{dbname}', dbname)}`,
    ),
    ...(spec.env ?? []).flatMap((e) =>
      (e.comment ? [`# ${second ? ownWebhook(spec, e.comment) : e.comment}`] : []).concat(
        `${e.name}=${e.example}`,
      ),
    ),
  ]
  if (lines.length) {
    if (existsSync(p.envExample)) {
      const current = await readFile(p.envExample, 'utf8')
      const have = new Set(current.split('\n').map(lineName))
      const missing = lines.filter((line) => {
        const name = lineName(line)
        return name === undefined || !have.has(name)
      })
      const names = missing.map(lineName).filter(Boolean)
      if (names.length) {
        plan.writes.set(p.envExample, `${current.replace(/\n*$/, '')}\n${missing.join('\n')}\n`)
        plan.changes.push({ file: '.env.example', change: `add ${names.join(', ')}` })
      }
    } else {
      plan.notes.push(
        `There is no .env.example: set ${lines.map(lineName).filter(Boolean).join(', ')} where the app reads its settings.`,
      )
    }
  }

  // resources generated while the app had no logins are open to everyone: say which, now it has one
  if (spec.provides === 'Auth') {
    const open = await publicResources(p.srcDir)
    if (open.length)
      plan.notes.push(
        `These resources were made without auth and are public to everyone: ${open.map(rel).join(', ')}. Set their access ('auth', 'admin', a role list, { owner }) now.`,
      )
  }

  plan.notes.push(...(spec.notes ?? []))

  // files from the app templates, only where nothing exists yet
  if (spec.templates?.length) {
    const values = {
      name: pkgName,
      title: pkgName,
      dbname,
      database: dialect,
      sql: 'yes',
      auth:
        spec.name === 'better-auth' || wired.some((w) => w.name === 'better-auth')
          ? 'better-auth'
          : spec.name === 'jwt'
            ? 'jwt'
            : 'none',
      queue: 'none',
      cache: 'none',
      mail: 'none',
      validation: 'typebox',
      docs: 'yes',
      redis: 'no',
      service: 'no',
      broker: 'none',
    }
    for (const folder of spec.templates) {
      for (const file of await readTemplate(
        join(templatesRoot(), 'new', folder),
        values,
        dialect,
      )) {
        const target = join(p.root, file.path)
        if (existsSync(target)) {
          plan.notes.push(`${file.path} already exists and was left as it is.`)
          continue
        }
        plan.writes.set(target, file.content)
        plan.changes.push({ file: file.path, change: 'create' })
      }
    }
  }

  // models for an app on Prisma: all of them, or none when one of the names is taken
  if (here.prismaModels) {
    const file = join(p.root, 'prisma', 'schema.prisma')
    const models = await readFile(join(templatesRoot(), 'prisma', here.prismaModels), 'utf8')
    const names = modelsIn(models)
    if (!existsSync(file)) {
      plan.notes.push(
        `There is no prisma/schema.prisma: add the models ${names.join(', ')} to your schema (${GUIDE}).`,
      )
    } else {
      const current = await readFile(file, 'utf8')
      const have = modelsIn(current)
      const taken = names.filter((name) => have.includes(name))
      if (taken.length === 0) {
        plan.writes.set(file, `${current.replace(/\n*$/, '')}\n\n${models}`)
        plan.changes.push({ file: rel(file), change: `add the models ${names.join(', ')}` })
      } else {
        plan.notes.push(
          `prisma/schema.prisma already has ${taken.join(', ')} and was left as it is: check that ${names.join(', ')} have the fields in ${GUIDE}.`,
        )
      }
    }
  }

  // generated code stays out of git
  if (spec.gitignore?.length) {
    const file = join(p.root, '.gitignore')
    const current = existsSync(file) ? await readFile(file, 'utf8') : ''
    const have = new Set(current.split('\n').map((l) => l.trim()))
    const missing = spec.gitignore.filter((line) => !have.has(line))
    if (missing.length) {
      plan.writes.set(
        file,
        `${current.replace(/\n*$/, '')}${current ? '\n' : ''}${missing.join('\n')}\n`,
      )
      plan.changes.push({ file: '.gitignore', change: `add ${missing.join(', ')}` })
    }
  }

  // tables of the plugin are exported from the database schema file
  if (spec.schemaExport) {
    const schemaFile = join(p.srcDir, 'database', 'schema.ts')
    if (!existsSync(schemaFile))
      throw new CliError(
        'NO_DATABASE',
        `${rel(schemaFile)} does not exist: ${spec.name} needs the database set up (tmn add drizzle).`,
      )
    const line = `export * from '${importPath(schemaFile, join(p.srcDir, spec.schemaExport))}'`
    const current = plan.writes.get(schemaFile) ?? (await readFile(schemaFile, 'utf8'))
    if (!current.includes(line)) {
      plan.writes.set(schemaFile, `${current.replace(/\n*$/, '')}\n${line}\n`)
      plan.changes.push({ file: rel(schemaFile), change: `export its tables (${line})` })
    }
  }
  return plan
}

async function planRemove(ctx: CommandContext, asked: PluginSpec): Promise<PluginPlan> {
  const p = projectOf(ctx)
  let spec = asked
  const rel = (path: string) => relative(ctx.cwd, path)
  const plan: PluginPlan = { action: 'remove', spec, writes: new Map(), changes: [], notes: [] }
  let app = await readFile(p.app, 'utf8')
  const appName = rel(p.app)
  const wired = wiredPlugins(appName, app)
  if (!wired.some((w) => w.name === spec.name))
    throw new CliError('NOT_ADDED', `${spec.name} is not used in ${appName}.`)
  const dependents = wired.filter((w) => buildsOn(w, spec.name))
  if (dependents.length)
    throw new CliError(
      'IN_USE',
      `${dependents.map((d) => d.name).join(', ')} needs ${spec.name}: remove ${dependents.length > 1 ? 'them' : 'it'} first.`,
    )
  const others = wired.filter((w) => w.name !== spec.name)
  const here = specFor(spec, wired, p.root)
  spec = here.spec
  plan.spec = spec

  // other code that imports the package or what it needs
  const sources = (await listSources(p.srcDir)).filter((f) => f !== p.app)
  const contents = new Map(
    await Promise.all(sources.map(async (f) => [f, await readFile(f, 'utf8')] as const)),
  )
  // a real import of the package or one of its subpaths, not a mention in a comment
  const importers = (pkg: string) => {
    const escaped = pkg.replace(/[/@]/g, '\\$&')
    const pattern = new RegExp(`(?:from|import)\\s*\\(?\\s*['"]${escaped}(?:/[^'"]*)?['"]`)
    const code = (text: string) =>
      text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    return [...contents].filter(([, text]) => pattern.test(code(text))).map(([f]) => rel(f))
  }
  const users = importers(spec.package)
  if (users.length && ctx.flags.force !== true)
    throw new CliError(
      'IN_USE',
      `${users.join(', ')} still imports ${spec.package}. Change that code first, or pass --force.`,
    )

  // src/app.ts
  app = removeUse(appName, app, 'app', spec.call)
  for (const from of [spec.package, `${spec.package}/mysql`, `${spec.package}/sqlite`])
    app = removeImport(appName, app, from, [spec.call])
  for (const extra of spec.imports ?? []) {
    const from = extra.local ? importPath(p.app, join(p.srcDir, extra.from)) : extra.from
    // the settings import stays: a new app imports it whether or not a plugin reads it
    if (extra.from === 'config/env') continue
    const without = removeImport(appName, app, from, extra.names)
    // keep an import the rest of the file still uses
    const stillUsed = extra.names.some((n) => new RegExp(`\\b${n}\\b`).test(without))
    if (!stillUsed) app = without
  }
  plan.writes.set(p.app, app)
  plan.changes.push({ file: appName, change: `remove .use(${spec.use}) and its import` })

  // env.ts and .env.example: only what no remaining plugin needs
  const needed = new Set(
    others.flatMap((o) => [
      ...(o.appEnv ?? []).map((e) => e.name),
      ...(o.env ?? []).map((e) => e.name),
    ]),
  )
  if (spec.appEnv?.length && existsSync(p.envFile)) {
    let env = await readFile(p.envFile, 'utf8')
    const removed: string[] = []
    for (const entry of spec.appEnv) {
      if (needed.has(entry.name)) continue
      const next = removeObjectEntry(rel(p.envFile), env, 'env', entry.name, entry.schema)
      if (next !== env) removed.push(entry.name)
      env = next
    }
    if (removed.length) {
      plan.writes.set(p.envFile, env)
      plan.changes.push({ file: rel(p.envFile), change: `remove ${removed.join(', ')}` })
    }
  }
  if (existsSync(p.envExample)) {
    const names = new Set([
      ...(spec.appEnv ?? []).map((e) => e.name),
      ...(spec.env ?? []).map((e) => e.name),
    ])
    for (const name of needed) names.delete(name)
    const current = await readFile(p.envExample, 'utf8')
    const comments = new Set(
      (spec.env ?? []).flatMap((e) =>
        e.comment ? [`# ${e.comment}`, `# ${ownWebhook(spec, e.comment)}`] : [],
      ),
    )
    const kept = current.split('\n').filter((line) => {
      const name = lineName(line)
      return !(name && names.has(name)) && !comments.has(line)
    })
    if (kept.length !== current.split('\n').length) {
      plan.writes.set(p.envExample, kept.join('\n'))
      plan.changes.push({ file: '.env.example', change: `remove ${[...names].join(', ')}` })
    }
  }

  // package.json: the package, and what only it needed
  const stillNeeded = new Set(others.flatMap((o) => Object.keys(o.dependencies)))
  const stillNeededDev = new Set(others.flatMap((o) => Object.keys(o.devDependencies ?? {})))
  const pkg = await readFile(p.packageJson, 'utf8')
  const dropped: string[] = []
  const edited = editPackage(pkg, (dependencies, devDependencies) => {
    for (const name of Object.keys(spec.devDependencies ?? {})) {
      if (!(name in devDependencies) || stillNeededDev.has(name)) continue
      delete devDependencies[name]
      dropped.push(name)
    }
    for (const name of Object.keys(spec.dependencies)) {
      if (!(name in dependencies) || stillNeeded.has(name)) continue
      if (name !== spec.package && importers(name).length > 0) continue
      delete dependencies[name]
      dropped.push(name)
    }
  })
  if (edited !== pkg) {
    plan.writes.set(p.packageJson, edited)
    plan.changes.push({ file: 'package.json', change: `remove ${dropped.join(', ')}` })
  }

  for (const folder of spec.templates ?? []) {
    const files = (
      await readTemplate(join(templatesRoot(), 'new', folder), {
        database: 'postgres',
        sql: 'yes',
        auth: 'none',
        queue: 'none',
        cache: 'none',
        mail: 'none',
        validation: 'typebox',
        docs: 'yes',
        redis: 'no',
        service: 'no',
        broker: 'none',
        name: 'app',
        title: 'app',
        dbname: 'app',
      })
    )
      .map((f) => f.path)
      .filter((f) => existsSync(join(p.root, f)))
    if (files.length)
      plan.notes.push(
        `Kept ${files.join(', ')}: delete ${files.length > 1 ? 'them' : 'it'} if nothing uses ${files.length > 1 ? 'them' : 'it'}.`,
      )
  }
  if (here.prismaModels)
    plan.notes.push('Kept its models in prisma/schema.prisma: deleting them drops their tables.')
  if (spec.schemaExport)
    plan.notes.push(`Kept the export of ${spec.schemaExport} in src/database/schema.ts.`)
  return plan
}

function describe(plan: PluginPlan): string[] {
  const { spec } = plan
  const lines = [
    `${plan.action === 'add' ? 'Adding' : 'Removing'} ${spec.name} (${spec.package}): ${spec.summary}`,
    `  provides   ${spec.provides}`,
  ]
  if (plan.action === 'add') {
    if (spec.adds.routes?.length) lines.push(`  routes     ${spec.adds.routes.join(', ')}`)
    if (spec.adds.tables?.length) lines.push(`  tables     ${spec.adds.tables.join(', ')}`)
    if (spec.adds.events?.length) lines.push(`  events     ${spec.adds.events.join(', ')}`)
    const env = [...(spec.appEnv ?? []).map((e) => e.name), ...(spec.env ?? []).map((e) => e.name)]
    if (env.length) lines.push(`  env        ${[...new Set(env)].join(', ')}`)
    if (!spec.adds.routes?.length && !spec.adds.tables?.length && !spec.adds.events?.length)
      lines.push('  adds no routes, tables or events')
  }
  lines.push(out.bold('Changes:'))
  for (const c of plan.changes) lines.push(`  ${out.cyan(c.file.padEnd(24))} ${c.change}`)
  return lines
}

/** Is `.env.local` ignored by git (or, without git, named by `.gitignore`)? */
async function ignoresEnvLocal(root: string): Promise<boolean> {
  try {
    const child = Bun.spawn(['git', 'check-ignore', '-q', '.env.local'], {
      cwd: root,
      stdout: 'ignore',
      stderr: 'ignore',
    })
    const code = await child.exited
    if (code === 0) return true
    if (code === 1) return false
  } catch {
    // no git: read .gitignore below
  }
  const lines = (await readFile(join(root, '.gitignore'), 'utf8').catch(() => ''))
    .split('\n')
    .map((l) => l.trim())
  return ['.env.local', '.env.*', '.env*', '*.local', '/.env.local'].some((p) => lines.includes(p))
}

async function executeTool(ctx: CommandContext, action: 'add' | 'remove', spec: ToolSpec) {
  const p = ctx.project()
  const writes = new Map<string, string>()
  const changes: Change[] = []
  const notes: string[] = []
  const pkgFile = join(p.root, 'package.json')
  const pkgSource = await readFile(pkgFile, 'utf8')
  // a package the app already has, in either list, keeps its place and range
  const extras = (
    deps: Record<string, string>,
    other: Record<string, string>,
    wanted?: Readonly<Record<string, string>>,
  ) => {
    const added: string[] = []
    for (const [name, range] of Object.entries(wanted ?? {}))
      if (deps[name] === undefined && other[name] === undefined) {
        deps[name] = range
        added.push(`${name} ${range}`)
      }
    return added
  }
  let addedDeps: string[] = []
  let addedDevDeps: string[] = []
  const pkg = editPackage(pkgSource, (dependencies, devDependencies) => {
    if (action === 'add') {
      delete dependencies[spec.package]
      devDependencies[spec.package] ??= spec.range
      addedDeps = extras(dependencies, devDependencies, spec.dependencies)
      addedDevDeps = extras(devDependencies, dependencies, spec.devDependencies)
    } else {
      delete dependencies[spec.package]
      delete devDependencies[spec.package]
    }
  })
  if (pkg !== pkgSource) {
    writes.set(pkgFile, pkg)
    changes.push({
      file: 'package.json',
      change:
        action === 'add'
          ? `add ${spec.package} ${spec.range}${addedDevDeps.length ? `, ${addedDevDeps.join(', ')}` : ''} to devDependencies`
          : `remove ${spec.package}`,
    })
    if (addedDeps.length)
      changes.push({ file: 'package.json', change: `add ${addedDeps.join(', ')} to dependencies` })
  }
  if (action === 'add' && spec.jsx) {
    const file = join(p.root, 'tsconfig.json')
    const source = await readFile(file, 'utf8').catch(() => undefined)
    if (source === undefined)
      notes.push('there is no tsconfig.json: set "jsx": "react-jsx" in yours.')
    else {
      let json: { compilerOptions?: Record<string, unknown> } | undefined
      try {
        json = JSON.parse(source) as typeof json
      } catch {
        notes.push(
          'tsconfig.json has comments, so it was left alone: add "jsx": "react-jsx" to its compilerOptions.',
        )
      }
      if (json && json.compilerOptions?.jsx === undefined) {
        json.compilerOptions = { ...json.compilerOptions, jsx: 'react-jsx' }
        writes.set(file, `${JSON.stringify(json, null, 2)}\n`)
        changes.push({
          file: 'tsconfig.json',
          change: 'set "jsx": "react-jsx" (templates are .tsx)',
        })
      }
    }
  }
  if (action === 'remove' && (spec.dependencies || spec.devDependencies))
    notes.push(
      `kept ${Object.keys({ ...spec.dependencies, ...spec.devDependencies }).join(', ')}: your templates still use them.`,
    )
  const configName = relative(ctx.cwd, p.file)
  const config = await readFile(p.file, 'utf8')
  const edited =
    action === 'add'
      ? addTool(configName, config, spec.package)
      : removeTool(configName, config, spec.package)
  if (edited !== config) {
    writes.set(p.file, edited)
    changes.push({
      file: configName,
      change: `${action === 'add' ? 'add' : 'remove'} '${spec.package}' ${action === 'add' ? 'to' : 'from'} tools`,
    })
  } else if (action === 'add') {
    throw new CliError('ALREADY_ADDED', `${spec.package} is already in tools in ${configName}.`)
  }
  if (action === 'add' && spec.envLocal && !(await ignoresEnvLocal(p.root))) {
    const file = join(p.root, '.gitignore')
    const current = await readFile(file, 'utf8').catch(() => '')
    writes.set(
      file,
      `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}.env.local\n`,
    )
    changes.push({ file: '.gitignore', change: 'add .env.local (devtools writes only there)' })
  }
  if (action === 'add') notes.push(...(spec.notes ?? []))

  ctx.print(
    `${action === 'add' ? 'Adding' : 'Removing'} ${spec.name} (${spec.package}): ${spec.summary}`,
  )
  ctx.print(out.bold('Changes:'))
  for (const c of changes) ctx.print(`  ${out.cyan(c.file.padEnd(24))} ${c.change}`)
  for (const n of notes) ctx.print(note(n))
  let apply = ctx.yes
  if (!apply && ctx.interactive) apply = await ctx.ask.confirm(`\nApply these changes?`, false)
  const base = { action, plugin: spec.name, package: spec.package, tool: true, changes, notes }
  if (!apply) {
    ctx.print(
      `\n${out.yellow('Nothing was changed.')} Run it again with ${out.cyan('--yes')} to apply.`,
    )
    return { ...base, applied: false, installed: false }
  }
  for (const [path, content] of writes) await writeFile(path, content)
  let installed = false
  if (ctx.flags['no-install'] !== true) {
    installed = await spawnStep('bun install', ['bun', 'install'], p.root)
    if (!installed)
      ctx.log('bun install failed: the files are changed, run it again from the folder.')
  }
  ctx.print(
    `\n${success(`${action === 'add' ? 'Added' : 'Removed'} ${spec.name}.`)}${installed || action === 'remove' ? '' : ` Run ${out.cyan('bun install')}.`}`,
  )
  return { ...base, applied: true, installed }
}

async function execute(ctx: CommandContext, action: 'add' | 'remove') {
  const name = ctx.args[0]
  const known = [...PLUGINS.map((p) => p.name), ...TOOLS.map((t) => t.name)].join(', ')
  if (!name) throw usage(`name the plugin: tmn ${action} <plugin>. Plugins: ${known}.`)
  const tool = findTool(name)
  if (tool) return executeTool(ctx, action, tool)
  const spec = findPlugin(name)
  if (!spec)
    throw new CliError(
      'UNKNOWN_PLUGIN',
      `'${name}' is not a plugin tmn knows. Official plugins: ${known}.`,
    )
  // before any file changes: an invalid lock file stops the command here, with nothing half done
  await checkSkillsState(ctx.project().root)
  const plan = action === 'add' ? await planAdd(ctx, spec) : await planRemove(ctx, spec)
  const preview = describe(plan)
  for (const line of preview) ctx.print(line)
  for (const n of plan.notes) ctx.print(note(n))

  let apply = ctx.yes
  if (!apply && ctx.interactive) apply = await ctx.ask.confirm(`\nApply these changes?`, false)
  const base = {
    action,
    plugin: spec.name,
    package: spec.package,
    provides: spec.provides,
    changes: plan.changes,
    notes: plan.notes,
  }
  if (!apply) {
    ctx.print(
      `\n${out.yellow('Nothing was changed.')} Run it again with ${out.cyan('--yes')} to apply.`,
    )
    return { ...base, applied: false, installed: false, skills: [], removedSkills: [] }
  }
  for (const [path, content] of plan.writes) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  let installed = false
  if (ctx.flags['no-install'] !== true) {
    installed = await spawnStep('bun install', ['bun', 'install'], ctx.project().root)
    if (!installed)
      ctx.log('bun install failed: the files are changed, run it again from the folder.')
  }
  const root = ctx.project().root
  // the package is installed now, so the skills it ships can be copied; removing it takes them away again
  let skills: string[] = []
  let removedSkills: string[] = []
  if (action === 'add') {
    const found = await installPluginSkills(root, spec.package)
    skills = found.installed
    for (const s of found.skipped) ctx.log(`skipped skill ${s.skill}: ${s.reason}`)
    for (const name of skills)
      ctx.print(success(`Installed the skill ${name} (.agents/skills/${name}).`))
  } else {
    removedSkills = await removePluginSkills(root, spec.package)
    for (const name of removedSkills) ctx.print(success(`Removed the skill ${name}.`))
  }
  ctx.print(
    `\n${success(`${action === 'add' ? 'Added' : 'Removed'} ${spec.name}.`)}${installed || action === 'remove' ? '' : ` Run ${out.cyan('bun install')}.`}`,
  )
  if (action === 'add' && !installed && skills.length === 0 && hasKit(root))
    ctx.print('If the plugin ships skills, run `tmn ai update` after bun install to add them.')
  return { ...base, applied: true, installed, skills, removedSkills }
}

/**
 * Adds a plugin to an app `tmn new` has just written, with the code `tmn add` uses. The app's
 * packages are not installed yet, so its `temenos.config.ts` cannot be loaded: the settings a new
 * app always has are given directly. Nothing is printed and nothing is installed.
 */
export async function addPluginToNewApp(
  dir: string,
  plugin: string,
  validation: 'typebox' | 'zod',
): Promise<void> {
  const project = {
    root: dir,
    file: join(dir, 'temenos.config.ts'),
    app: join(dir, 'src', 'app.ts'),
    entry: join(dir, 'src', 'main.ts'),
    srcDir: join(dir, 'src'),
    validation,
    database: dir,
    tools: [],
    clients: [],
  }
  const nothing = () => {}
  await execute(
    {
      args: [plugin],
      flags: { 'no-install': true },
      cwd: dir,
      json: true,
      yes: true,
      interactive: false,
      ask: undefined as never,
      config: project,
      project: () => project,
      print: nothing,
      log: nothing,
    },
    'add',
  )
}

const FLAGS = {
  database: {
    type: 'string',
    description: 'drizzle: postgres (default), mysql or sqlite',
  },
  'no-install': { type: 'boolean', description: 'do not run bun install afterwards' },
} as const

export const addCommand: Command = {
  name: 'add',
  summary: 'Add an official plugin to the app',
  usage: `add <plugin> [--database postgres|mysql|sqlite] [--yes] [--no-install] [--json]\n    plugins: ${[...PLUGINS, ...TOOLS].map((p) => p.name).join(', ')}`,
  flags: FLAGS,
  run: (ctx) => execute(ctx, 'add'),
}

export const removeCommand: Command = {
  name: 'remove',
  summary: 'Remove an official plugin from the app',
  usage: 'remove <plugin> [--yes] [--force] [--no-install] [--json]',
  flags: {
    ...FLAGS,
    force: { type: 'boolean', description: 'remove it even though other code imports the package' },
  },
  run: (ctx) => execute(ctx, 'remove'),
}
