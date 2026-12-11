import { type SQL, sql } from 'drizzle-orm'
import { Database, definePlugin } from 'temenos'
import { postgresClassifier } from './classify'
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
}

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
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        // a Drizzle transaction's own `.transaction()` opens a savepoint
        transaction: (fn, outer) => ((outer as DrizzleClient | undefined) ?? db).transaction(fn),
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
        // unique → 409 DUPLICATE, foreign key → 409 REFERENCE_ERROR, not-null/check → 400
        classify: postgresClassifier(() => db._?.fullSchema),
      }),
    // `/ready` answers 503 when this throws, so a load balancer stops sending traffic
    health: ping,
  })()
}
