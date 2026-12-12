import { type SQL, sql } from 'drizzle-orm'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { postgresClassifier } from './classify'
import { type FilesTable, filesStore } from './files'
import { type OutboxTable, outboxStore } from './outbox'

/** What the plugin needs from a Drizzle client (any Postgres driver: `bun-sql`, `node-postgres`, …). */
export interface DrizzleClient {
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>
  execute(query: SQL): PromiseLike<unknown>
  /** Drizzle's own metadata; `fullSchema` maps column names to your schema's property names. */
  readonly _?: { readonly fullSchema?: Record<string, unknown> }
}

/** Options of `drizzle()`. */
export interface DrizzleOptions {
  /**
   * The table made by `outboxTable()`. With it, events emitted inside `transaction()` are stored
   * with your data and survive a crash; without it they are delivered from memory only.
   */
  outbox?: OutboxTable
  /**
   * The table made by `filesTable()`. With it every stored file gets a row (owner, size, type), and
   * files that were stored but never kept are deleted after 24 hours.
   */
  files?: FilesTable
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
 * import { drizzle } from '@temenos/drizzle'
 * export const app = createApp().use(drizzle(db)).use(loanRoutes)
 */
export function drizzle(db: DrizzleClient, options: DrizzleOptions = {}) {
  /** One round trip to the database; `/ready` reports what it throws. */
  const ping = async () => {
    await db.execute(sql`select 1`)
  }
  return definePlugin({
    name: 'drizzle',
    temenos: '^0',
    provides: Database,
    // hourly sweep of files nobody kept; runs once across instances like any cron
    jobs: options.files ? [filesCleanup] : [],
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        // a Drizzle transaction's own `.transaction()` opens a savepoint
        transaction: (fn, outer) =>
          Promise.resolve(((outer as DrizzleClient | undefined) ?? db).transaction(fn)).catch(
            explainNoTransactions,
          ),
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
        ...(options.files ? { files: filesStore(db, options.files) } : {}),
        // unique → 409 DUPLICATE, foreign key → 409 REFERENCE_ERROR, not-null/check → 400
        classify: postgresClassifier(() => db._?.fullSchema),
      }),
    // `/ready` answers 503 when this throws, so a load balancer stops sending traffic
    health: ping,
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
