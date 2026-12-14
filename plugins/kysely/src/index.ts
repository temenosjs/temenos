import { sql } from 'kysely'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { kyselyClassifier } from './classify'
import { type Executor, filesStore, outboxStore } from './stores'

export { kyselyClassifier } from './classify'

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
}

const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Connects your Kysely database to the app, so `transaction()` knows which database to use. Wrap the
 * instance with `database()` so queries inside `transaction()` use it automatically. Add it in
 * `app.ts` before the modules that use it. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const db = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: env.DATABASE_URL }) }) }))
 *
 * // src/app.ts
 * import { kysely } from '@temenosjs/kysely'
 * export const app = createApp().use(kysely(db)).use(loanRoutes)
 */
export function kysely(db: KyselyLike & Executor, options: KyselyOptions = {}) {
  const ping = async () => {
    await sql`select 1`.execute(db)
  }
  let savepoints = 0

  return definePlugin({
    name: 'kysely',
    temenos: '^0',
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
        classify: kyselyClassifier,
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
