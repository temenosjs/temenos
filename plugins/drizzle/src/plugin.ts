import { type SQL, sql } from 'drizzle-orm'
import { PgPreparedQuery } from 'drizzle-orm/pg-core'
import { cron, currentTenant, Database, definePlugin, provider, storage } from 'temenos'
import type { AuditTable } from './audit'
import { auditStore } from './audit-store'
import { postgresClassifier, postgresTimeout } from './classify'
import { TENANT_SETTING } from './columns/tenant'
import { type FilesTable, filesStore } from './files'
import { type InboxTable, inboxStore } from './inbox'
import { type NotificationTables, postgresNotifications } from './notifications'
import { type OutboxTable, outboxStore } from './outbox'
import { driverClient, readPool } from './pool'
import { type SagaTable, sagaStore } from './sagas'
import { writeSqlInOnePass } from './sql-text'
import { schemaPerTenantClients } from './tenant-mode'
import { watchPrepared } from './watch'

/** What the plugin needs from a Drizzle client (any Postgres driver: `bun-sql`, `node-postgres`, …). */
export interface DrizzleClient {
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>
  execute(query: SQL): PromiseLike<unknown>
  /** Drizzle's own metadata; `fullSchema` maps column names to your schema's property names. */
  readonly _?: { readonly fullSchema?: Record<string, unknown> }
}

/** How `drizzle()` keeps tenants apart: either or both. */
export interface TenantOptions {
  /**
   * Row-level security: each transaction of a tenant's request sets the Postgres setting the policies
   * read (`app.tenant_id`, or the name given), so tables with `tenantId()` and `tenantPolicy()` show
   * only that tenant's rows. `true` uses the default setting name.
   */
  rls?: boolean | string
  /**
   * Schema per tenant: each transaction of a tenant's request runs with `search_path` set to that
   * tenant's schema, and to nothing else: a table the tenant's schema does not have is an error, not
   * a table of the same name in `public`. A transaction with no tenant resolves no table names.
   * Return a plain name such as `` `t_${id}` ``.
   */
  schema?: (tenantId: string) => string
  /**
   * With `schema`: schemas whose tables every tenant shares, searched after the tenant's own schema
   * (and alone in a transaction with no tenant), such as `['shared']` or `['public']`. Keep no
   * tenant tables in them: a table missing from a tenant's schema would be found there.
   */
  sharedSchemas?: readonly string[]
}

/** Options of `drizzle()`. */
export interface DrizzleOptions {
  /**
   * The table made by `outboxTable()`. With it, events emitted inside `transaction()` are stored
   * with your data and survive a crash; without it they are delivered from memory only.
   */
  outbox?: OutboxTable
  /**
   * The table made by `inboxTable()`. With it, a message from a broker is recorded in the same
   * transaction as its listener's writes, so a message delivered twice runs once (ADR-108).
   */
  inbox?: InboxTable
  /**
   * Keeps tenants' data apart (needs `createApp({ tenant })`). It takes effect inside `transaction()`:
   * run a tenant's queries there. Without a tenant nothing is set, so a tenant's tables show no rows.
   */
  tenant?: TenantOptions
  /**
   * The table made by `filesTable()`. With it every stored file gets a row (owner, size, type), and
   * files that were stored but never kept are deleted after 24 hours.
   */
  files?: FilesTable
  /** The table made by `sagaTable()`: sagas keep their state there and resume after a crash. */
  sagas?: SagaTable
  /**
   * The tables made by `notificationTables()`, by their exported names: pass your schema module
   * (`import * as schema`). `notify()` then keeps notifications, settings and devices there.
   */
  notifications?: NotificationTables
  /** The table made by `auditTable()`: the audit log, written in the same transaction as the change. */
  audit?: AuditTable
}

/** Neon's HTTP driver cannot hold a transaction open; say which driver to use instead of its bare message. */
function explainNoTransactions(error: unknown): never {
  if (error instanceof Error && /No transactions support in neon-http/.test(error.message))
    throw new Error(
      "transaction() needs a driver that can hold a transaction open, and 'drizzle-orm/neon-http' cannot. Use 'drizzle-orm/neon-serverless' (a Pool over WebSockets) or a plain Postgres driver.",
      { cause: error },
    )
  throw error
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Postgres keeps 63 bytes of a name. */
const MAX_IDENTIFIER_BYTES = 63
/** Checks a schema name from the app's options and returns it quoted. */
function quotedSchema(name: string, option: string): string {
  if (typeof name !== 'string' || !IDENTIFIER.test(name)) {
    throw new Error(
      `drizzle({ tenant: { ${option} } }) gave "${name}", which is not a plain schema name`,
    )
  }
  // Postgres cuts a longer name short without a word, so two tenants could share a schema
  if (Buffer.byteLength(name) > MAX_IDENTIFIER_BYTES) {
    throw new Error(
      `drizzle({ tenant: { ${option} } }) gave a name of more than ${MAX_IDENTIFIER_BYTES} bytes, which Postgres would cut short`,
    )
  }
  return `"${name}"`
}

/** The `search_path` of a transaction with no tenant: the shared schemas, or no schema at all. */
const sharedPath = (options: TenantOptions) =>
  (options.sharedSchemas ?? []).map((name) => quotedSchema(name, 'sharedSchemas')).join(', ')

/** What a schema-per-tenant plugin remembers between transactions (never which schemas exist). */
interface SchemaWatch {
  logger: { error(message: string, fields?: Record<string, unknown>): void }
  /** Table names already reported as existing in a tenant schema and a shared or default one. */
  reported: Set<string>
  /** Whether a first tenant transaction has looked for such names. */
  looked: boolean
  /** Whether the hint for a missing table was logged. */
  hinted: boolean
}

/**
 * Once per app: names of tables that exist in the tenant's schema and also in a schema the
 * connection searches by default or that is shared. A query outside `transaction()`, or one for a
 * tenant whose schema lacks the table, would use that other table. Only said, never an error.
 */
async function reportSharedNames(
  tx: DrizzleClient,
  schema: string,
  watch: SchemaWatch | undefined,
) {
  if (!watch || watch.looked) return
  watch.looked = true
  try {
    const names = await firstValue(
      tx,
      sql`select string_agg(distinct other.relname || ' (' || n.nspname || ')', ', ') as value
          from pg_class mine
          join pg_namespace mn on mn.oid = mine.relnamespace and mn.nspname = ${schema}
          join pg_class other on other.relname = mine.relname and other.oid <> mine.oid and other.relkind in ('r', 'p', 'v', 'm')
          join pg_namespace n on n.oid = other.relnamespace and n.nspname = any(current_schemas(false))
          where mine.relkind in ('r', 'p', 'v', 'm')`,
    )
    if (names && !watch.reported.has(names)) {
      watch.reported.add(names)
      watch.logger.error(
        `schema per tenant: these tables exist in a tenant's schema and also in a schema that is shared or searched by default: ${names}. A query outside transaction(), and one for a tenant whose schema lacks the table when that schema is in sharedSchemas, uses the copy every tenant can reach. Keep tenant tables only in the tenants' schemas (see the multi-tenancy guide).`,
      )
    }
  } catch {
    // only advice: the catalogue may not be readable by this role
  }
}

/** Applies the tenant to a transaction that just began; both settings end with the transaction. */
async function scopeToTenant(
  tx: DrizzleClient,
  options: TenantOptions,
  tenant: string,
  watch?: SchemaWatch,
) {
  if (options.rls) {
    const setting = options.rls === true ? TENANT_SETTING : options.rls
    await tx.execute(sql`select set_config(${setting}, ${tenant}, true)`)
  }
  if (options.schema) {
    const name = options.schema(tenant)
    const quoted = quotedSchema(name, 'schema')
    const shared = sharedPath(options)
    const path = shared ? `${quoted}, ${shared}` : quoted
    // what the connection searches before the path is changed (its default, or the shared schemas)
    await reportSharedNames(tx, name, watch)
    // One statement checks that the schema exists and sets the path, in every transaction: a schema
    // that is not there (never made, or dropped since) would be skipped without a word, and the
    // tenant would read and write whatever comes next on the path.
    const set = await firstValue(
      tx,
      sql`select set_config('search_path', ${path}, true) as value where to_regnamespace(${quoted}) is not null`,
    )
    if (set === null) {
      throw new Error(
        `the tenant '${tenant}' has no schema "${name}" yet: create it and run its migrations before the tenant is used`,
      )
    }
  }
}

/** In a schema-per-tenant app, a transaction with no tenant sees the shared schemas only. */
async function scopeToNoTenant(tx: DrizzleClient, options: TenantOptions) {
  if (!options.schema) return
  await tx.execute(sql`select set_config('search_path', ${sharedPath(options)}, true)`)
}

/** Postgres: a table, type or function name that the search path does not resolve. */
const UNDEFINED_NAME = new Set(['42P01', '42883', '42704'])

/** Says once what a missing table means in a schema-per-tenant app; the error itself is unchanged. */
function hintOnMissingName(error: unknown, watch: SchemaWatch): void {
  if (watch.hinted) return
  for (
    let e = error as { code?: unknown; errno?: unknown; cause?: unknown } | undefined, i = 0;
    e && i < 5;
    i++
  ) {
    if (UNDEFINED_NAME.has(String(e.code)) || UNDEFINED_NAME.has(String(e.errno))) {
      watch.hinted = true
      watch.logger.error(
        "schema per tenant: a query named a table, type or function the transaction's search_path does not have. A tenant's transaction searches the tenant's own schema only, and a transaction with no tenant searches none. For tables every tenant shares, name their schema in drizzle(db, { tenant: { schema, sharedSchemas: ['shared'] } }) (['public'] gives the behaviour of earlier versions), or declare them with pgSchema() so their names are qualified.",
      )
      return
    }
    e = e.cause as typeof e
  }
}

/** One row's first column of a raw query, whatever shape the driver returns rows in. */
async function firstValue(tx: DrizzleClient, query: SQL): Promise<string | null> {
  const result = await tx.execute(query)
  const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])
  const value = (rows[0] as { value?: unknown } | undefined)?.value
  return typeof value === 'string' ? value : null
}

/**
 * Applies the tenant (or none) inside a savepoint. A savepoint that rolls back undoes the settings by
 * itself; one that is released would leave them on the outer transaction, so the returned function
 * puts the outer transaction's own values back. Nothing is run when the setting is already right.
 */
async function rescopeToTenant(
  tx: DrizzleClient,
  options: TenantOptions,
  tenant: string | null,
  watch?: SchemaWatch,
): Promise<() => Promise<void>> {
  const undo: Array<() => PromiseLike<unknown>> = []
  if (options.rls) {
    const setting = options.rls === true ? TENANT_SETTING : options.rls
    const previous =
      (await firstValue(tx, sql`select current_setting(${setting}, true) as value`)) ?? ''
    const wanted = tenant ?? ''
    if (previous !== wanted) {
      await tx.execute(sql`select set_config(${setting}, ${wanted}, true)`)
      undo.push(() => tx.execute(sql`select set_config(${setting}, ${previous}, true)`))
    }
  }
  if (options.schema) {
    const previous = await firstValue(tx, sql`select current_setting('search_path') as value`)
    const schemaOnly = {
      schema: options.schema,
      ...(options.sharedSchemas && { sharedSchemas: options.sharedSchemas }),
    }
    if (tenant === null) await scopeToNoTenant(tx, schemaOnly)
    else await scopeToTenant(tx, schemaOnly, tenant, watch)
    undo.push(() => tx.execute(sql`select set_config('search_path', ${previous ?? ''}, true)`))
  }
  return async () => {
    for (const step of undo) await step()
  }
}

/**
 * In production, says so once when the connection has no statement timeout: one slow query could
 * then hold its connection, and the pool, for as long as it runs (ADR-132). Never fails the start.
 */
async function warnWithoutTimeout(
  db: DrizzleClient,
  logger: { warn(message: string): void },
): Promise<void> {
  if (process.env.NODE_ENV !== 'production') return
  try {
    const value = await firstValue(db, sql`select current_setting('statement_timeout') as value`)
    if (value === '0') {
      logger.warn(
        "the database connection has no statement timeout, so one slow query can hold a connection for as long as it runs. Set one where the client is made, for example new SQL({ url, connection: { statement_timeout: 30_000 } }), or on the database role: ALTER ROLE app SET statement_timeout = '30s'.",
      )
    }
  } catch {
    // the database may not answer yet; /ready reports that
  }
}

/**
 * Row-level security does nothing for a superuser, a role with BYPASSRLS, or the owner of a table
 * that is not FORCEd: every tenant would see every row, with no error anywhere. Says so loudly at
 * start (ADR-197). Never fails the start: the database may not answer yet.
 */
async function warnWithoutRowSecurity(
  db: DrizzleClient,
  logger: { error(message: string): void },
): Promise<void> {
  try {
    const bypass = await firstValue(
      db,
      sql`select case when rolsuper or rolbypassrls then 'yes' else 'no' end as value from pg_roles where rolname = current_user`,
    )
    const owned = await firstValue(
      db,
      sql`select string_agg(c.relname, ', ') as value from pg_class c where c.relkind = 'r' and c.relrowsecurity and not c.relforcerowsecurity and pg_get_userbyid(c.relowner) = current_user`,
    )
    if (bypass === 'yes') {
      logger.error(
        'tenant: { rls: true } is set, but the app connects as a superuser or a role with BYPASSRLS: row-level security is NOT applied and every tenant can read every row. Connect as a plain role that does not own the tables (see the multi-tenancy guide).',
      )
    } else if (owned) {
      logger.error(
        `tenant: { rls: true } is set, but the app's database role owns ${owned}: row-level security is NOT applied to a table's owner. Connect as another role, or run ALTER TABLE ... FORCE ROW LEVEL SECURITY.`,
      )
    }
  } catch {
    // the database may not answer yet; /ready reports that
  }
}

/** Files stored but not kept (their transaction rolled back, or `storage.keep` was never called) older than this are deleted. */
const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Connects your Drizzle database to the app, so `transaction()` knows which database to use.
 * Pass the `db` you wrapped with `database()`. Add it in `app.ts` before the modules that use it.
 *
 * @example
 * // src/database/db.ts
 * export const db = database(drizzle({ client: new SQL(env.DATABASE_URL), schema }))
 *
 * // src/app.ts
 * import { drizzle } from '@temenosjs/drizzle'
 * export const app = createApp().use(drizzle(db)).use(loanRoutes)
 */
export function drizzle(db: DrizzleClient, options: DrizzleOptions = {}) {
  if (options.tenant?.sharedSchemas) {
    if (!options.tenant.schema) {
      throw new Error(
        'drizzle({ tenant: { sharedSchemas } }) goes with tenant.schema (schema per tenant): without it the search_path is never changed.',
      )
    }
    sharedPath(options.tenant) // refuses a name that is not a plain schema name
  }
  if (options.tenant?.schema) schemaPerTenantClients.add(db)
  watchPrepared(PgPreparedQuery)
  writeSqlInOnePass()
  /** One round trip to the database; `/ready` reports what it throws. */
  const ping = async () => {
    await db.execute(sql`select 1`)
  }
  return definePlugin({
    name: 'drizzle',
    temenos: '^1',
    provides: Database,
    // hourly sweep of files nobody kept; runs once across instances like any cron
    jobs: options.files ? [filesCleanup] : [],
    setup: ({ provide, logger }) => {
      const watch: SchemaWatch | undefined = options.tenant?.schema
        ? { logger, reported: new Set(), looked: false, hinted: false }
        : undefined
      provide(Database, {
        client: db,
        // a Drizzle transaction's own `.transaction()` opens a savepoint
        transaction: (fn, outer) => {
          const tenant = options.tenant ? currentTenant() : null
          const base = (outer as DrizzleClient | undefined) ?? db
          const scope = options.tenant as TenantOptions
          const open = !options.tenant
            ? base.transaction(fn)
            : base.transaction(async (tx) => {
                const client = tx as DrizzleClient
                if (outer === undefined) {
                  if (tenant !== null) await scopeToTenant(client, scope, tenant, watch)
                  else await scopeToNoTenant(client, scope)
                  return fn(tx)
                }
                // a savepoint (a nested transaction, or each request of a rollback test) runs as its
                // own tenant, or as none, and gives the outer transaction its own setting back
                const restore = await rescopeToTenant(client, scope, tenant, watch)
                const result = await fn(tx)
                await restore()
                return result
              })
          const explained = watch
            ? Promise.resolve(open).catch((error: unknown) => {
                hintOnMissingName(error, watch)
                throw error
              })
            : Promise.resolve(open)
          return explained.catch(explainNoTransactions)
        },
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws
        async tryLock(key, work) {
          return db.transaction(async (tx) => {
            const result = await (tx as { execute(query: SQL): PromiseLike<unknown> }).execute(
              sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as locked`,
            )
            const rows = Array.isArray(result)
              ? result
              : ((result as { rows?: unknown[] }).rows ?? [])
            const locked = (rows[0] as { locked?: unknown } | undefined)?.locked
            if (locked !== true && locked !== 't') return false
            await work()
            return true
          })
        },
        ...(options.outbox ? { outbox: outboxStore(db, options.outbox) } : {}),
        ...(options.inbox ? { inbox: inboxStore(db, options.inbox) } : {}),
        ...(options.files ? { files: filesStore(db, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(db, options.audit) } : {}),
        ...(options.sagas ? { sagas: sagaStore(db, options.sagas) } : {}),
        ...(options.notifications
          ? { notifications: postgresNotifications(db, options.notifications) }
          : {}),
        // unique → 409 DUPLICATE, foreign key → 409 REFERENCE_ERROR, not-null/check → 400
        classify: postgresClassifier(() => db._?.fullSchema),
        // statement_timeout / lock_timeout → 503 DATABASE_TIMEOUT; the pool's figures on /metrics
        timeout: postgresTimeout,
        pool: () => readPool(driverClient(db)),
      })
    },
    // `/ready` answers 503 when this throws, so a load balancer stops sending traffic
    health: ping,
    onStart: async ({ logger }) => {
      await warnWithoutTimeout(db, logger)
      if (options.tenant?.rls) await warnWithoutRowSecurity(db, logger)
    },
  })()
}

export const filesCleanup = cron('files-cleanup', '17 * * * *', async () => {
  const files = provider(Database).files
  if (!files) return
  for (;;) {
    const keys = await files.pending({
      olderThan: new Date(Date.now() - ORPHAN_AFTER_MS),
      limit: 200,
    })
    for (const key of keys) await storage.delete(key)
    if (keys.length < 200) return
  }
})
