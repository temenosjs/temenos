import { sql } from 'kysely'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { kyselyClassifier, kyselyTimeout } from './classify'
import { auditStore, type Executor, filesStore, outboxStore } from './stores'
import { watchPool } from './watch-pg'

/**
 * What the plugin needs from a Kysely instance: transactions and raw queries. A `Kysely` and the
 * transaction inside `transaction().execute()` both qualify.
 */
export interface KyselyLike {
  // biome-ignore lint/suspicious/noExplicitAny: Kysely's transaction type carries your table types
  transaction(): { execute<T>(fn: (trx: any) => Promise<T>): Promise<T> }
}

/** Options of `kysely()`. */
export interface KyselyOptions {
  /**
   * The outbox table (`outbox_events` in the docs' SQL). With it, events emitted inside
   * `transaction()` are stored with your data and survive a crash; without it they are delivered
   * from memory only.
   */
  outbox?: string
  /**
   * The files table (`files`). With it every stored file gets a row, and files stored but never
   * kept are deleted after 24 hours.
   */
  files?: string
  /**
   * The table the audit log goes to (`audit_log` in the guide's SQL). With it `audit.record()`
   * writes who changed what in the same transaction as the change.
   */
  audit?: string
  /**
   * The node-postgres `Pool` you gave the dialect. With it `/metrics` shows the pool's open, idle
   * and waiting connections (ADR-132), and slow and repeated queries are logged (ADR-191); Kysely
   * does not hand its pool out, so it must be passed.
   */
  pool?: PgPoolLike
}

/** The counters a node-postgres `Pool` keeps. */
export interface PgPoolLike {
  /** Connections open now, busy or idle. */
  readonly totalCount: number
  /** Open connections nobody uses now. */
  readonly idleCount: number
  /** Queries waiting for a connection to come free. */
  readonly waitingCount: number
  /** The options the pool was made with; `max` is its size. */
  readonly options?: { readonly max?: number }
}

const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Connects your Kysely database to the app, so `transaction()` knows which database to use. Wrap the
 * instance with `database()` so queries inside `transaction()` use it automatically. Add it in
 * `app.ts` before the modules that use it. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const pool = new Pool({ connectionString: env.DATABASE_URL, statement_timeout: 30_000 })
 * export const db = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }))
 *
 * // src/app.ts
 * import { kysely } from '@temenosjs/kysely'
 * export const app = createApp().use(kysely(db, { pool })).use(loanRoutes)
 */
export function kysely(db: KyselyLike & Executor, options: KyselyOptions = {}) {
  const ping = async () => {
    await sql`select 1`.execute(db)
  }
  let savepoints = 0
  if (options.pool) watchPool(options.pool)

  return definePlugin({
    name: 'kysely',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        async transaction(fn, outer) {
          if (outer === undefined) return db.transaction().execute((trx) => fn(trx))
          // Kysely has no nested transaction: a savepoint in the open one is the same thing
          const handle = outer as Executor
          const name = sql.id(`temenos_sp_${++savepoints}`)
          await sql`savepoint ${name}`.execute(handle)
          try {
            const result = await fn(handle)
            await sql`release savepoint ${name}`.execute(handle)
            return result
          } catch (error) {
            await sql`rollback to savepoint ${name}`.execute(handle).catch(() => {})
            await sql`release savepoint ${name}`.execute(handle).catch(() => {})
            throw error
          }
        },
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws
        tryLock(key, work) {
          return db.transaction().execute(async (trx) => {
            const { rows } = await sql<{
              locked: unknown
            }>`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as locked`.execute(trx)
            if (rows[0]?.locked !== true) return false
            await work()
            return true
          })
        },
        ...(options.outbox ? { outbox: outboxStore(db, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(db, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(db, options.audit) } : {}),
        classify: kyselyClassifier,
        // statement_timeout / lock_timeout → 503 DATABASE_TIMEOUT
        timeout: kyselyTimeout,
        ...(options.pool && {
          pool: () => {
            const pool = options.pool as PgPoolLike
            return {
              open: pool.totalCount,
              idle: pool.idleCount,
              waiting: pool.waitingCount,
              ...(typeof pool.options?.max === 'number' && { max: pool.options.max }),
            }
          },
        }),
      }),
    health: ping,
  })()
}

const filesCleanup = cron('files-cleanup', '17 * * * *', async () => {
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
