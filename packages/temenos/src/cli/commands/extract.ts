import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { isServiceName, urlVariable } from '../../services/names'
import { loadProjectConfig, type ResolvedProjectConfig } from '../config'
import { CliError } from '../errors'
import { readSources, type SourceFile } from '../inspect/source'
import type { Command, CommandContext } from '../runner'
import { err, out, steps, success } from '../ui'
import { requireWorkspace } from '../workspace'

const usage = (message: string) => new CliError('USAGE', message, 2)

/** One thing found in the code, with where it is. */
interface Finding {
  readonly file: string
  readonly message: string
}

/** The names a file imports from each file of the project, by target file. */
function namedImports(file: string, source: string): Map<string, string[]> {
  const found = new Map<string, string[]>()
  let body: Record<string, unknown>[]
  try {
    body = (
      parseSync(file, source, { lang: 'ts' }).program as unknown as {
        body: Record<string, unknown>[]
      }
    ).body
  } catch {
    return found
  }
  for (const node of body) {
    if (node.type !== 'ImportDeclaration') continue
    const from = (node.source as { value?: string }).value ?? ''
    const names = ((node.specifiers ?? []) as { type: string; imported?: { name?: string } }[]).map(
      (s) => (s.type === 'ImportSpecifier' ? (s.imported?.name ?? '*') : '*'),
    )
    found.set(from, [...(found.get(from) ?? []), ...names])
  }
  return found
}

const exported = (source: string, call: RegExp) =>
  [...source.matchAll(new RegExp(`export const (\\w+)\\s*=\\s*${call.source}`, 'g'))].map(
    (m) => m[1] as string,
  )

/** What `tmn extract` finds about a module before it moves anything. */
export interface ExtractAnalysis {
  readonly module: string
  readonly files: readonly string[]
  readonly tables: readonly string[]
  readonly events: readonly string[]
  /** Problems that stop the move. */
  readonly blocking: readonly Finding[]
  /** Calls into the module's service from the rest of the app: they become service() calls. */
  readonly serviceCalls: readonly Finding[]
  /** Events of the module that other modules emit or listen to: they move to the contracts package. */
  readonly sharedEvents: readonly Finding[]
}

/** Reads the app and finds what stands between a module and its own service. */
export async function analyseModule(
  config: ResolvedProjectConfig,
  name: string,
): Promise<ExtractAnalysis> {
  const moduleDir = join(config.srcDir, 'modules', name)
  if (!existsSync(moduleDir))
    throw new CliError(
      'NOT_FOUND',
      `no module '${name}' in ${relative(config.root, join(config.srcDir, 'modules')) || 'src/modules'}.`,
    )
  const files = (await readdir(moduleDir)).sort()
  const sources = await readSources(config.srcDir)
  const schemaFile = join(moduleDir, `${name}.schema.ts`)
  const schema = existsSync(schemaFile) ? await readFile(schemaFile, 'utf8') : ''
  const tables = exported(schema, /(?:pgTable|sqliteTable|mysqlTable)\(/)
  const events = exported(schema, /(?:event|command)\(/)
  const blocking: Finding[] = []
  const serviceCalls: Finding[] = []
  const sharedEvents: Finding[] = []
  const inModule = (s: SourceFile | undefined) => s?.module === name
  const byFile = new Map(sources.map((s) => [s.file, s]))

  for (const source of sources) {
    const text = await readFile(source.file, 'utf8')
    const names = namedImports(source.file, text)
    for (const ref of source.imports) {
      const target = ref.target ? byFile.get(ref.target) : undefined
      if (inModule(source) && target?.module && target.module !== name) {
        blocking.push({
          file: source.rel,
          message: `imports ${target.rel}: in its own service, '${name}' cannot import the '${target.module}' module. Call it over HTTP (service()) or react to its events first.`,
        })
      }
      if (!inModule(source) && inModule(target) && target) {
        const imported = names.get(ref.specifier) ?? []
        if (target.kind === 'schema') {
          const usedTables = imported.filter((n) => tables.includes(n) || n === '*')
          if (usedTables.length)
            blocking.push({
              file: source.rel,
              message: `uses the tables of '${name}' (${usedTables.join(', ')}): a service owns its data. Ask the module's service for it instead, then extract.`,
            })
          for (const event of imported.filter((n) => events.includes(n)))
            sharedEvents.push({
              file: source.rel,
              message: `uses ${event}: move it to packages/contracts with { version: 1 }, import it from there in both services`,
            })
        } else if (target.kind === 'service') {
          serviceCalls.push({
            file: source.rel,
            message: `calls ${imported.join(', ')} from ${target.rel}: give '${name}' an internal route for it and call that with service<App>('${name}')`,
          })
        } else if (target.kind !== 'test' && source.rel !== 'app.ts') {
          blocking.push({
            file: source.rel,
            message: `imports ${target.rel}: other modules may import only ${name}.service.ts and ${name}.schema.ts (tmn doctor)`,
          })
        }
      }
    }
  }
  return { module: name, files, tables, events, blocking, serviceCalls, sharedEvents }
}

/** The data migration plan, for a person to review and run: never run by tmn. */
function migrationPlan(
  analysis: ExtractAnalysis,
  from: { name: string; path: string },
  to: { name: string; path: string },
): string {
  const tables = analysis.tables.length
    ? analysis.tables.map((t) => `- \`${t}\``).join('\n')
    : '- (the module declares no table in its schema file)'
  const findings = (list: readonly Finding[]) =>
    list.length ? list.map((f) => `- [ ] \`${f.file}\` ${f.message}`).join('\n') : '- nothing'
  return `# Extracting \`${analysis.module}\` from ${from.name} into ${to.name}

Written by \`tmn extract\`. Read it, change it, and run the data steps yourself: tmn never moves data.

## What moved
The module's files were copied to \`${to.path}/src/modules/${analysis.module}/\` and mounted in
\`${to.path}/src/app.ts\`. Nothing was deleted from ${from.name} yet: it keeps working until the cut-over.

## Code to change before the cut-over
Calls into the module from the rest of ${from.name}:
${findings(analysis.serviceCalls)}

Events the rest of ${from.name} shares with the module:
${findings(analysis.sharedEvents)}

## Tables that move
${tables}

## Data migration (review, then run by hand)
1. In ${to.name}: \`tmn db generate --name initial\`, then \`tmn db migrate\` against its new database.
2. Stop writes to these tables in ${from.name} (a maintenance window, or a feature flag on the
   routes that write them).
3. Copy the rows, for Postgres for example:
   \`pg_dump --data-only ${analysis.tables.map((t) => `-t <${t} table name>`).join(' ') || '-t <table>'} "$MONOLITH_DATABASE_URL" | psql "$${urlVariable(to.name).replace('_URL', '')}_DATABASE_URL"\`
   For SQLite or MySQL use \`.dump\` or \`mysqldump --no-create-info\` the same way.
4. Check the counts match on both sides.
5. Deploy ${from.name} calling ${to.name} (the changes above), and ${to.name} with its data.
6. When nothing reads the old tables any more: remove \`src/modules/${analysis.module}/\` and its
   \`.use(...)\` from ${from.name}, then drop the tables in a later migration (expand, then contract).
`
}

async function copyModule(fromDir: string, toDir: string): Promise<string[]> {
  await mkdir(toDir, { recursive: true })
  const copied: string[] = []
  for (const file of await readdir(fromDir)) {
    await copyFile(join(fromDir, file), join(toDir, file))
    copied.push(file)
  }
  return copied
}

/** `tmn extract <module>`: moves a module of this app into a new service of the system. */
export const extractCommand: Command = {
  name: 'extract',
  summary: 'Move a module of this app into a new service of the system',
  usage: 'extract <module> [--to services/<name>] [--port <port>] [--check]',
  flags: {
    to: { type: 'string', description: "the new service's folder (default services/<module>)" },
    port: { type: 'string', description: 'its development port (default: the next free one)' },
    check: {
      type: 'boolean',
      description: 'only report what stands in the way; change nothing',
    },
  },
  async run(ctx: CommandContext) {
    const name = ctx.args[0]
    if (!name)
      throw usage("say which module: 'tmn extract <module>', for example 'tmn extract loans'.")
    const config = ctx.project()
    const found = await requireWorkspace(ctx.cwd)
    const fromEntry = Object.entries(found.workspace.services).find(
      ([, s]) => join(found.root, s.path) === config.root,
    )
    if (!fromEntry)
      throw new CliError(
        'NOT_A_SERVICE',
        `${relative(found.root, config.root) || '.'} is not a service of ${found.workspace.name}: list it in temenos.workspace.ts first.`,
      )
    const to =
      typeof ctx.flags.to === 'string' ? ctx.flags.to.replace(/\/+$/, '') : `services/${name}`
    const service = to.split('/').pop() ?? name
    if (!isServiceName(service))
      throw usage(
        `'${service}' is not a service name: lower-case letters and digits, words joined by '-'.`,
      )
    if (to !== `services/${service}`)
      throw usage(`services live in services/<name>: use --to services/${service}.`)

    const analysis = await analyseModule(config, name)
    const report = {
      module: name,
      from: fromEntry[0],
      service,
      tables: analysis.tables,
      events: analysis.events,
      blocking: analysis.blocking,
      serviceCalls: analysis.serviceCalls,
      sharedEvents: analysis.sharedEvents,
    }
    const rel = (p: string) => relative(ctx.cwd, p) || p
    const list = (title: string, items: readonly Finding[], mark: string) => {
      if (!items.length) return
      ctx.print(`\n${title}`)
      for (const f of items) ctx.print(`  ${mark} ${f.file}: ${f.message}`)
    }
    if (analysis.blocking.length) {
      list(`'${name}' cannot move yet:`, analysis.blocking, out.red('✗'))
      throw new CliError(
        'BOUNDARY',
        `${analysis.blocking.length} thing${analysis.blocking.length === 1 ? '' : 's'} tie '${name}' to the rest of the app. Change them, then run tmn extract again.`,
      )
    }
    if (ctx.flags.check === true) {
      ctx.print(success(`'${name}' can move into its own service.`))
      list(
        'To change in this app before the cut-over:',
        [...analysis.serviceCalls, ...analysis.sharedEvents],
        '•',
      )
      return { ...report, moved: false }
    }

    // the new service, made the way `tmn gen service` makes one, with this app's database
    const database = detectDatabase(config)
    const { genService } = await import('./system')
    const created = await genService(
      {
        ...ctx,
        args: [],
        cwd: found.root,
        flags: {
          ...(typeof ctx.flags.port === 'string' ? { port: ctx.flags.port } : {}),
          database: await database,
          auth: 'none',
          queue: 'none',
        },
        yes: true,
        interactive: false,
        print: () => undefined,
      },
      service,
    )
    const serviceDir = join(found.root, to)
    // mount it the way `tmn gen module` does, then put the module's own files in place
    const { genCommand } = await import('./gen')
    // the service was just written from the template, with the default layout; it may not load
    // yet (its packages are installed by the next 'bun install')
    const serviceConfig = (await loadProjectConfig(serviceDir).catch(() => ({
      root: serviceDir,
      file: join(serviceDir, 'temenos.config.ts'),
      app: join(serviceDir, 'src/app.ts'),
      entry: join(serviceDir, 'src/main.ts'),
      srcDir: join(serviceDir, 'src'),
      validation: config.validation,
      database: serviceDir,
      tools: [],
      clients: [],
    }))) as ResolvedProjectConfig & { readonly file: string }
    await genCommand.run({
      ...ctx,
      args: ['module', name],
      flags: {},
      cwd: serviceDir,
      config: serviceConfig,
      project: () => serviceConfig,
      print: () => undefined,
    })
    const moved = await copyModule(
      join(config.srcDir, 'modules', name),
      join(serviceConfig.srcDir, 'modules', name),
    )
    // the module's tables, by name, where drizzle-kit and the database client find them
    const schemaIndex = join(serviceConfig.srcDir, 'database', 'schema.ts')
    if (analysis.tables.length > 0 && existsSync(schemaIndex)) {
      const line = `export { ${analysis.tables.join(', ')} } from '../modules/${name}/${name}.schema'`
      const current = await readFile(schemaIndex, 'utf8')
      if (!current.includes(line))
        await writeFile(schemaIndex, `${current.replace(/\n*$/, '')}\n${line}\n`)
    }
    const planPath = join(serviceDir, 'EXTRACTED.md')
    await writeFile(
      planPath,
      migrationPlan(
        analysis,
        { name: fromEntry[0], path: fromEntry[1].path },
        { name: service, path: to },
      ),
    )

    ctx.print(
      success(
        `Moved the module ${name} into the new service ${service} (${rel(serviceDir)}, port ${created.port}).`,
      ),
    )
    for (const file of moved)
      ctx.print(
        `${out.green('copied')}   ${rel(join(serviceConfig.srcDir, 'modules', name, file))}`,
      )
    ctx.print(
      `${out.green('created')}  ${rel(planPath)}  (the data migration plan: review it, run it by hand)`,
    )
    list(
      'To change in this app before the cut-over:',
      [...analysis.serviceCalls, ...analysis.sharedEvents],
      '•',
    )
    if (!analysis.serviceCalls.length && !analysis.sharedEvents.length)
      ctx.log(`${err.green('✓')} nothing else in ${fromEntry[0]} calls '${name}' directly.`)
    const nextSteps = [
      `cd ${relative(ctx.cwd, found.root) || '.'}`,
      'bun install',
      ...(analysis.tables.length ? [`cd ${to} && tmn db generate --name initial`] : []),
      'tmn doctor --system',
    ]
    ctx.print(`\n${steps('Next:', nextSteps)}`)
    return {
      ...report,
      moved: true,
      path: to,
      port: created.port,
      files: moved,
      plan: relative(found.root, planPath),
      nextSteps,
    }
  },
}

/** The database the new service gets: the one this app uses. */
async function detectDatabase(config: ResolvedProjectConfig): Promise<string> {
  const pkg = JSON.parse(
    await readFile(join(config.root, 'package.json'), 'utf8').catch(() => '{}'),
  ) as { dependencies?: Record<string, string> }
  const deps = Object.keys(pkg.dependencies ?? {})
  const example = await readFile(join(config.root, '.env.example'), 'utf8').catch(() => '')
  const url = /^DATABASE_URL=(.*)$/m.exec(example)?.[1] ?? ''
  if (!deps.includes('@temenosjs/drizzle')) return 'none'
  if (deps.includes('mysql2') || url.startsWith('mysql')) return 'mysql'
  if (url.startsWith('file:') || url.endsWith('.db')) return 'sqlite'
  return 'postgres'
}
