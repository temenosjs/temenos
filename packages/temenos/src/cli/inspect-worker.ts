// Run by `tmn` in the project folder (so `.env` is read), never imported: it loads the app and
// prints one line, `\u0001tmn<json>`, for the command that started it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseSync } from 'oxc-parser'
import { describeRoutes, specPathOf } from '../elysia/inspect'
import { type CollectedEnvVariable, ENV_COLLECTOR } from '../env/define-env'
import { readFromFile } from '../env/secret-files'
import { readDialect } from './dialect'
import { describeVariable } from './env-describe'
import {
  catalogOf,
  type DbObject,
  judgeApplied,
  migrationSignatures,
} from './inspect/migration-objects'

const [mode, file] = process.argv.slice(2)
// the app is loaded to look at it: its listeners must not take messages from the broker
;(globalThis as Record<symbol, unknown>)[Symbol.for('temenos.inspecting')] = true
const MARK = '\u0001tmn'

/**
 * Hands the answer to `tmn` and exits. The answer goes to the file `tmn` named, written in full before
 * the exit: written to a pipe, a large answer (a 1 MB OpenAPI document) was cut off by the exit.
 */
function emit(data: unknown): never {
  const json = JSON.stringify(data)
  const answerFile = process.env.TMN_ANSWER_FILE
  if (answerFile) writeFileSync(answerFile, json, { mode: 0o600, flag: 'wx' })
  else process.stdout.write(`\n${MARK}${json}\n`)
  process.exit(0)
}

/** A module of the project's own dependencies (not ours: the project decides the version). */
function fromProject<T>(specifier: string): Promise<T> {
  const resolved = createRequire(join(process.cwd(), 'package.json')).resolve(specifier)
  return import(pathToFileURL(resolved).href) as Promise<T>
}

/** The names `export const ...` declares in a file, in the order written. */
function exportOrder(path: string): string[] {
  const body = (
    parseSync(path, readFileSync(path, 'utf8'), { lang: 'ts' }).program as unknown as {
      body: { type: string; declaration?: { declarations?: { id: { name?: string } }[] } | null }[]
    }
  ).body
  const names: string[] = []
  for (const node of body) {
    if (node.type !== 'ExportNamedDeclaration') continue
    for (const d of node.declaration?.declarations ?? []) if (d.id.name) names.push(d.id.name)
  }
  return names
}

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The migrations the folder holds, in the order they apply, from drizzle-kit's journal (`meta/_journal.json`). */
function journal(folder: string): string[] {
  const file = join(folder, 'meta', '_journal.json')
  if (!existsSync(file)) return []
  return (JSON.parse(readFileSync(file, 'utf8')) as { entries: { tag: string }[] }).entries.map(
    (e) => e.tag,
  )
}

/** True when the error says the user may not read something (Postgres 42501, MySQL 1142). */
function permissionDenied(error: unknown): boolean {
  const e = error as { errno?: unknown; code?: unknown; message?: unknown }
  if (e?.errno === '42501' || e?.code === '42501') return true
  if (e?.errno === 1142 || e?.code === 'ER_TABLEACCESS_DENIED_ERROR') return true
  return /permission denied|access denied|command denied/i.test(
    typeof e?.message === 'string' ? e.message : '',
  )
}

/**
 * True when reading the migrations table failed because it does not exist yet (nothing applied).
 * Anything else, such as a user without permission to read it, is passed on: the count is unknown.
 */
function missingTable(error: unknown): boolean {
  const e = error as { errno?: unknown; code?: unknown; message?: unknown }
  // Postgres 42P01 undefined_table (also when the drizzle schema is missing), MySQL 1146
  if (e?.errno === '42P01' || e?.code === '42P01') return true
  if (e?.errno === 1146 || e?.code === 'ER_NO_SUCH_TABLE') return true
  const message = typeof e?.message === 'string' ? e.message : ''
  return /no such table|relation .* does not exist/i.test(message)
}

interface Connection {
  /**
   * How many migrations the database has applied (0 when its bookkeeping table does not exist
   * yet). Throws when the table cannot be read, such as for lack of permission.
   */
  applied(): Promise<number>
  /**
   * The tables and columns that exist, from the system catalog, which a user without rights on the
   * migrations table can still read. Postgres only (`undefined` elsewhere).
   */
  catalog?(): Promise<DbObject[]>
  migrate(folder: string): Promise<void>
  close(): Promise<void>
}

type MigrateFn = (db: unknown, config: { migrationsFolder: string }) => unknown

/** The project's own database client and Drizzle's migrator for its dialect (`drizzle.config.ts`). */
async function connect(url: string): Promise<Connection> {
  const dialect = readDialect(process.env.TEMENOS_DATABASE_DIR ?? process.cwd()) ?? 'postgres'
  if (dialect === 'mysql') {
    const { createPool } = await fromProject<{ createPool(url: string): MysqlPool }>(
      'mysql2/promise',
    )
    const { drizzle } = await fromProject<{ drizzle(o: { client: unknown }): unknown }>(
      'drizzle-orm/mysql2',
    )
    const { migrate } = await fromProject<{ migrate: MigrateFn }>('drizzle-orm/mysql2/migrator')
    const pool = createPool(url)
    return {
      async applied() {
        try {
          const [rows] = await pool.query('select count(*) as n from __drizzle_migrations')
          return Number(rows[0]?.n ?? 0)
        } catch (error) {
          if (missingTable(error)) return 0
          throw error
        }
      },
      async migrate(folder) {
        await migrate(drizzle({ client: pool }), { migrationsFolder: folder })
      },
      close: () => pool.end(),
    }
  }
  if (dialect === 'sqlite') {
    const { Database } = await import('bun:sqlite')
    const { drizzle } = await fromProject<{ drizzle(client: unknown): unknown }>(
      'drizzle-orm/bun-sqlite',
    )
    const { migrate } = await fromProject<{ migrate: MigrateFn }>('drizzle-orm/bun-sqlite/migrator')
    const sqlite = new Database(url.replace(/^file:/, ''), { create: true })
    return {
      async applied() {
        try {
          const row = sqlite.query('select count(*) as n from __drizzle_migrations').get() as {
            n: number
          } | null
          return Number(row?.n ?? 0)
        } catch (error) {
          if (missingTable(error)) return 0
          throw error
        }
      },
      async migrate(folder) {
        await migrate(drizzle(sqlite), { migrationsFolder: folder })
      },
      async close() {
        sqlite.close()
      },
    }
  }
  const { SQL } = await import('bun')
  const client = new SQL(url)
  return {
    async applied() {
      try {
        return (
          (
            (await client.unsafe(
              'select count(*)::int as n from drizzle.__drizzle_migrations',
            )) as { n: number }[]
          )[0]?.n ?? 0
        )
      } catch (error) {
        if (missingTable(error)) return 0 // the table does not exist yet: nothing is applied
        throw error
      }
    },
    async catalog() {
      // pg_class and pg_attribute are readable by every user, whatever its rights on the tables
      const rows = (await client.unsafe(
        `select n.nspname as schema, c.relname as "table", a.attname as "column"
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           left join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
          where c.relkind in ('r', 'p', 'v', 'm', 'f')
            and n.nspname not in ('pg_catalog', 'information_schema')
            and n.nspname not like 'pg\\_toast%'`,
      )) as { schema: string; table: string; column: string | null }[]
      const out: DbObject[] = []
      const tables = new Set<string>()
      for (const r of rows) {
        const key = `${r.schema}.${r.table}`
        if (!tables.has(key)) {
          tables.add(key)
          out.push({ schema: r.schema, table: r.table })
        }
        if (r.column !== null) out.push({ schema: r.schema, table: r.table, column: r.column })
      }
      return out
    },
    async migrate(folder) {
      const { drizzle } = await fromProject<{ drizzle(options: { client: unknown }): unknown }>(
        'drizzle-orm/bun-sql',
      )
      const { migrate } = await fromProject<{ migrate: MigrateFn }>('drizzle-orm/bun-sql/migrator')
      await migrate(drizzle({ client }), { migrationsFolder: folder })
    },
    close: () => client.close(),
  }
}

interface MysqlPool {
  query(sql: string): Promise<[{ n?: unknown }[], unknown]>
  end(): Promise<void>
}

if (mode === 'contracts') {
  // the system's contracts package: every exported event and command, as JSON (tmn contracts)
  try {
    const exported = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
    const found: unknown[] = []
    for (const [name, value] of Object.entries(exported)) {
      const d = value as Record<string, unknown> | null
      if (!d || typeof d !== 'object' || typeof d.name !== 'string') continue
      if (!d.schema || typeof d.schema !== 'object') continue
      const also = d.alsoAs as { event?: { version?: number } } | undefined
      found.push({
        export: name,
        kind: d.kind === 'command' ? 'command' : 'event',
        name: d.name,
        version: typeof d.version === 'number' ? d.version : null,
        owner: typeof d.owner === 'string' ? d.owner : null,
        orderKey: typeof d.orderKey === 'string' ? d.orderKey : null,
        alsoAs: also?.event?.version ?? null,
        schema: JSON.parse(JSON.stringify(d.schema)),
      })
    }
    emit({ contracts: found })
  } catch (error) {
    emit({
      error: 'CONTRACTS_FAILED',
      message: `the contracts package did not load: ${failure(error)}`,
    })
  }
}

if (mode === 'migrations' || mode === 'migrate') {
  // the migration user's URL when the app's own user may not change (or read) the schema (ADR-145)
  const fromEnv = (name: string) => {
    const found = readFromFile(name)
    if (found?.problem) emit({ error: 'DATABASE_FAILED', message: found.problem })
    return found?.value ?? process.env[name] ?? ''
  }
  const migrationUrl = fromEnv('MIGRATION_DATABASE_URL')
  const url = migrationUrl || fromEnv('DATABASE_URL')
  if (!url)
    emit({
      error: 'NO_DATABASE_URL',
      message:
        'DATABASE_URL is not set (put it in .env, or MIGRATION_DATABASE_URL for migrations).',
    })
  const using = migrationUrl ? 'MIGRATION_DATABASE_URL' : 'DATABASE_URL'
  let connection: Connection | undefined
  try {
    connection = await connect(url)
    const folder = file as string
    const tags = journal(folder)
    const total = tags.length
    let before: number
    try {
      before = await connection.applied()
    } catch (error) {
      if (!permissionDenied(error)) throw error
      if (mode === 'migrate')
        emit({
          error: 'DATABASE_FAILED',
          message: `the ${using} user may not read Drizzle's migrations table, so it cannot migrate: ${failure(error)}. Set MIGRATION_DATABASE_URL to the URL of the user that owns the tables.`,
        })
      // judge from the tables and columns the migrations leave behind, which the catalog shows
      if (!connection.catalog) throw error
      const signatures = migrationSignatures(
        tags.map((tag) => {
          const sql = join(folder, `${tag}.sql`)
          return existsSync(sql) ? readFileSync(sql, 'utf8') : ''
        }),
      )
      const { applied, unsure } = judgeApplied(signatures, catalogOf(await connection.catalog()))
      emit({
        total,
        applied,
        pending: total - applied,
        unsure,
        estimated: failure(error),
      })
    }
    if (mode === 'migrate') {
      await connection.migrate(folder)
      const after = await connection.applied()
      emit({ total, applied: after - before, pending: Math.max(0, total - after) })
    }
    emit({ total, applied: before, pending: Math.max(0, total - before) })
  } catch (error) {
    emit({ error: 'DATABASE_FAILED', message: failure(error) })
  } finally {
    await connection?.close()
  }
}

if (mode === 'table') {
  try {
    const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
    const table = loaded[process.argv[4] as string]
    if (!table)
      emit({ error: 'NO_TABLE', message: `${file} does not export '${process.argv[4]}'.` })
    const orm = await fromProject<{
      getTableColumns(
        t: unknown,
      ): Record<string, { primary?: boolean; dataType?: string; name?: string }>
      getTableName(t: unknown): string
    }>('drizzle-orm')
    const columns = orm.getTableColumns(table)
    const key = Object.keys(columns).find((k) => columns[k]?.primary)
    emit({
      tableName: orm.getTableName(table),
      columns: Object.keys(columns),
      primaryKey: key ? { key, numeric: columns[key]?.dataType === 'number' } : null,
      version: 'version' in columns,
      softDelete: columns.deletedAt?.name === 'deleted_at',
    })
  } catch (error) {
    emit({ error: 'NO_TABLE', message: failure(error) })
  }
}

if (mode === 'seed') {
  try {
    const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
    // A module's exports come back in alphabetical order, but seeds depend on each other (a genre before
    // the books that use it), so run them in the order they are written in the file.
    const written = exportOrder(file as string)
    const names = [
      ...written.filter((n) => n in loaded),
      ...Object.keys(loaded).filter((n) => !written.includes(n)),
    ]
    const seeds = names
      .map((n) => loaded[n])
      .filter(
        (v): v is { name: string; run(): Promise<void> } =>
          typeof v === 'object' &&
          v !== null &&
          typeof (v as { run?: unknown }).run === 'function' &&
          typeof (v as { name?: unknown }).name === 'string',
      )
    const ran: string[] = []
    for (const seed of seeds) {
      try {
        await seed.run()
      } catch (error) {
        emit({
          error: 'SEED_FAILED',
          message: `seed '${seed.name}' failed: ${failure(error)}`,
          ran,
        })
      }
      ran.push(seed.name)
    }
    emit({ ran })
  } catch (error) {
    emit({ error: 'SEED_FAILED', message: failure(error) })
  }
}

if (mode === 'env') {
  // `describeEnv`: every variable `defineEnv` and the plugins declare, collected instead of exiting
  const collected: CollectedEnvVariable[] = []
  ;(globalThis as Record<symbol, unknown>)[ENV_COLLECTOR] = collected
  let error: string | undefined
  try {
    await import(pathToFileURL(file as string).href)
  } catch (e) {
    error = failure(e)
  }
  emit({ loaded: error === undefined, failure: error, variables: collected.map(describeVariable) })
}

if (mode === 'plugin') {
  // `tmn plugin check`: what the plugin functions exported from the entry file declare
  try {
    const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
    const key = Symbol.for('temenos.plugin')
    const plugins = Object.entries(loaded).flatMap(([exported, value]) => {
      const definition = (value as Record<symbol, unknown> | undefined)?.[key] as
        | Record<string, unknown>
        | undefined
      if (typeof value !== 'function' || !definition) return []
      const env = (definition.env ?? {}) as Record<string, { secret?: boolean }>
      const provides = ([] as { name: string }[]).concat((definition.provides ?? []) as never)
      const commands = (definition.commands ?? []) as { name: string; summary?: string }[]
      return [
        {
          export: exported,
          name: definition.name,
          temenos: definition.temenos ?? null,
          provides: provides.map((p) => p.name),
          env: Object.entries(env).map(([name, schema]) => ({
            name,
            secret: schema.secret === true,
          })),
          options: Object.keys(
            ((definition.options ?? {}) as { properties?: object }).properties ?? {},
          ),
          commands: commands.map((c) => ({ name: c.name, summary: c.summary ?? '' })),
          events: Object.keys((definition.events ?? {}) as object),
        },
      ]
    })
    emit({ plugins })
  } catch (error) {
    emit({ error: 'PLUGIN_FAILED', message: failure(error) })
  }
}

let app: { handle(request: Request): Promise<Response> | Response } | undefined
try {
  const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
  app = (loaded.app ?? loaded.default) as typeof app
  if (!app || typeof app.handle !== 'function')
    emit({
      error: 'NO_APP',
      message: `${file} does not export \`app\` (an app made by createApp()).`,
    })
} catch (error) {
  emit({ error: 'APP_FAILED', message: error instanceof Error ? error.message : String(error) })
}

const target = app as NonNullable<typeof app>

/** The commands the plugins used by the app add, from the app's store (nothing is started). */
function pluginCommands(): { plugin: string; commands: import('./runner').Command[] }[] {
  const prefix = 'temenos:commands:'
  const store = (target as unknown as { store: Record<string, unknown> }).store ?? {}
  return Object.entries(store)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, commands]) => ({ plugin: key.slice(prefix.length), commands: commands as never }))
}
if (mode === 'commands') {
  emit({
    plugins: pluginCommands().map(({ plugin, commands }) => ({
      name: plugin,
      commands: commands.map((c) => ({
        name: c.name,
        summary: c.summary,
        usage: c.usage ?? null,
        flags: c.flags ?? {},
      })),
    })),
  })
} else if (mode === 'run') {
  const request = JSON.parse(process.argv[4] as string) as {
    plugin: string
    command: string
    args: string[]
    flags: Record<string, string | boolean | undefined>
    json: boolean
    yes: boolean
    cwd: string
    config: Record<string, unknown>
  }
  const command = pluginCommands()
    .find((p) => p.plugin === request.plugin)
    ?.commands.find((c) => c.name === request.command)
  if (!command)
    emit({
      error: 'UNKNOWN_COMMAND',
      message: `the plugin '${request.plugin}' has no command '${request.command}'.`,
    })
  const printed: string[] = []
  const logged: string[] = []
  const refuse = () => {
    throw new Error('a plugin command cannot ask questions: take its answers from flags')
  }
  const ctx = {
    args: request.args,
    flags: request.flags,
    cwd: request.cwd,
    json: request.json,
    yes: request.yes,
    interactive: false,
    ask: { select: refuse, confirm: refuse, close: () => undefined },
    config: request.config,
    project: () => {
      if (!request.config.file)
        throw Object.assign(new Error('this folder is not inside a Temenos JS project'), {
          name: 'CliError',
          code: 'NO_PROJECT',
        })
      return request.config
    },
    print: (text: string) => {
      if (!request.json) printed.push(text)
    },
    log: (text: string) => void logged.push(text),
  }
  try {
    const result = await (command as import('./runner').Command).run(ctx as never)
    emit({ result: result ?? null, printed, logged })
  } catch (error) {
    const e = error as { name?: string; code?: string; message?: string }
    emit({
      error: e?.name === 'CliError' && e.code ? e.code : 'COMMAND_FAILED',
      message: e?.message ?? String(error),
      printed,
      logged,
    })
  }
} else if (mode === 'routes') {
  const { getAppConfig } = await import('../app/config')
  emit({
    routes: describeRoutes(target as never),
    trustProxy: getAppConfig(target as object).security.trustProxy,
  })
} else if (mode === 'openapi') {
  const path = specPathOf(target as never)
  if (!path) emit({ error: 'DOCS_DISABLED', message: 'The API reference is switched off.' })
  const response = await target.handle(new Request(`http://localhost${path}`))
  emit({ spec: await response.json() })
} else if (mode === 'dlq') {
  const request = JSON.parse(process.argv[4] as string) as {
    action: 'list' | 'show' | 'retry' | 'discard'
    id?: string
    group?: string
    limit?: number
  }
  try {
    // the first request starts the plugins (the broker connects)
    await target.handle(new Request('http://localhost/__tmn_dlq'))
    const { registryOf, getProvider } = await import('../plugins/registry')
    const { Broker } = await import('../plugins/contracts')
    const broker = getProvider(registryOf(target as never), Broker)
    if (!broker)
      emit({
        error: 'NO_BROKER',
        message:
          'this app has no broker plugin, so it has no dead-letter queue. Add one: tmn add nats (or broker-postgres).',
      })
    const letters = (broker as NonNullable<typeof broker>).deadLetters
    const group = request.group === undefined ? {} : { group: request.group }
    // a person reads these: fields marked pii, secret or encrypt are replaced (MICROSERVICES §7)
    const { definitionOfTopic } = await import('../events/broker')
    const { redactPayload } = await import('../events/secure')
    const registry = registryOf(target as never)
    const shown = (l: import('../plugins/contracts').DeadLetter) => ({
      ...l,
      message: {
        ...l.message,
        payload: redactPayload(
          registry && definitionOfTopic(registry, l.message.topic)?.schema,
          l.message.payload,
        ),
      },
    })
    if (request.action === 'list') {
      const list = await letters.list({ ...group, limit: request.limit ?? 50 })
      emit({ letters: list.map(shown), total: await letters.count(group) })
    }
    // `show`, `retry` and `discard` name one letter, found among the newest 10 000
    const all = (await letters.list({ ...group, limit: 10_000 })).map(shown)
    const letter = all.find((l) => l.id === request.id)
    if (!letter)
      emit({
        error: 'NOT_FOUND',
        message: `no dead letter '${request.id}'. 'tmn dlq list' shows them.`,
      })
    if (request.action === 'show') emit({ letter })
    const done =
      request.action === 'retry'
        ? await letters.retry(request.id as string)
        : await letters.discard(request.id as string)
    emit({ letter, done })
  } catch (error) {
    emit({ error: 'BROKER_FAILED', message: failure(error) })
  }
} else if (mode === 'sagas') {
  const request = JSON.parse(process.argv[4] as string) as {
    action: 'list' | 'show' | 'retry'
    id?: string
    name?: string
    status?: import('../plugins/contracts').SagaStatus[]
    limit?: number
  }
  try {
    // the first request starts the plugins (the database connects)
    await target.handle(new Request('http://localhost/__tmn_sagas'))
    const { registryOf, getProvider } = await import('../plugins/registry')
    const { Database } = await import('../plugins/contracts')
    const store = getProvider(registryOf(target as never), Database)?.sagas
    if (!store)
      emit({
        error: 'NO_SAGA_TABLE',
        message:
          'this app keeps its sagas in memory, so only the running process sees them. Add a saga table: sagaTable() from @temenosjs/drizzle, passed to drizzle(db, { sagas }).',
      })
    const sagas = store as NonNullable<typeof store>
    if (request.action === 'list') {
      emit({
        sagas: await sagas.list({
          limit: request.limit ?? 50,
          ...(request.name === undefined ? {} : { name: request.name }),
          ...(request.status === undefined ? {} : { status: request.status }),
        }),
      })
    }
    const saga = await sagas.get(request.id as string)
    if (!saga)
      emit({
        error: 'NOT_FOUND',
        message: `no saga run '${request.id}'. 'tmn sagas list' shows them.`,
      })
    const found = saga as NonNullable<typeof saga>
    if (request.action === 'show') emit({ saga: found })
    if (found.status !== 'failed')
      emit({
        error: 'NOT_FAILED',
        message: `saga run '${found.id}' is ${found.status}: only a run that stopped as failed (an undo that kept failing) is retried by hand. The others carry on by themselves.`,
      })
    const now = new Date()
    const retried = await sagas.update(
      undefined,
      {
        ...found,
        status: 'compensating',
        attempts: 0,
        wakeAt: now,
        leaseOwner: null,
        version: found.version + 1,
        updatedAt: now,
        log: [...found.log, { step: '', outcome: 'retry' as const, at: now.toISOString() }].slice(
          -50,
        ),
      },
      found.version,
    )
    if (!retried)
      emit({ error: 'CHANGED', message: `saga run '${found.id}' changed meanwhile; look again.` })
    emit({ saga: found, retried: true })
  } catch (error) {
    emit({ error: 'DATABASE_FAILED', message: failure(error) })
  }
} else if (mode === 'replay') {
  const request = JSON.parse(process.argv[4] as string) as {
    name?: string
    since?: string
    keep?: boolean
  }
  try {
    // the first request starts the plugins (the broker and the database connect)
    await target.handle(new Request('http://localhost/__tmn_replay'))
    const { registryOf } = await import('../plugins/registry')
    const { readModelsOf, replayReadModel } = await import('../read-models')
    const registry = registryOf(target as never)
    if (!registry) emit({ error: 'NO_APP', message: 'could not load the app.' })
    const models = readModelsOf(registry as NonNullable<typeof registry>)
    if (request.name === undefined) {
      emit({
        readModels: [...models.values()].map((m) => ({
          name: m.name,
          resets: m.reset !== undefined,
          topics: m.handlers.map((h) => `${h.event.name}.v${h.event.version}`),
        })),
      })
    }
    const result = await replayReadModel(
      registry as NonNullable<typeof registry>,
      request.name as string,
      {
        ...(request.since ? { since: new Date(request.since) } : {}),
        ...(request.keep ? { keep: true } : {}),
      },
    )
    emit({ result })
  } catch (error) {
    const e = error as { name?: string }
    emit({
      error: e?.name === 'TemenosConfigError' ? 'REPLAY_REFUSED' : 'REPLAY_FAILED',
      message: failure(error),
    })
  }
} else if (mode === 'ready') {
  const response = await target.handle(new Request('http://localhost/ready'))
  // the request started the plugins: which plugin provides what, with this environment (a plugin
  // added only when REDIS_URL is set is missing here when it is not set)
  const { registryOf } = await import('../plugins/registry')
  const providers: Record<string, string> = {}
  for (const [name, { plugin }] of registryOf(target as never)?.providers ?? [])
    providers[name] = plugin
  emit({ status: response.status, body: await response.text(), providers })
}
emit({ error: 'USAGE', message: `unknown mode ${mode}` })
