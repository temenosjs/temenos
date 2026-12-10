import { type SQL, sql } from 'drizzle-orm'
import { Database, definePlugin } from 'temenos'
import { postgresClassifier } from './classify'

/** What the plugin needs from a Drizzle client (any Postgres driver: `bun-sql`, `node-postgres`, …). */
export interface DrizzleClient {
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>
  execute(query: SQL): PromiseLike<unknown>
  /** Drizzle's own metadata; `fullSchema` maps column names to your schema's property names. */
  readonly _?: { readonly fullSchema?: Record<string, unknown> }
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
export function drizzle(db: DrizzleClient) {
  return definePlugin({
    name: 'drizzle',
    temenos: '^0',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        // a Drizzle transaction's own `.transaction()` opens a savepoint
        transaction: (fn, outer) => ((outer as DrizzleClient | undefined) ?? db).transaction(fn),
        ping: async () => {
          await db.execute(sql`select 1`)
        },
        // unique → 409 DUPLICATE, foreign key → 409 REFERENCE_ERROR, not-null/check → 400
        classify: postgresClassifier(() => db._?.fullSchema),
      }),
  })()
}
