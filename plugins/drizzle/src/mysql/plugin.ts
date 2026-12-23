import { createHash } from 'node:crypto'
import { type SQL, sql } from 'drizzle-orm'
import { MySqlPreparedQuery } from 'drizzle-orm/mysql-core'
import { Database, definePlugin } from 'temenos'
import { auditStore } from '../audit-store'
import { filesCleanup } from '../plugin'
import { driverClient, readPool } from '../pool'
import { writeSqlInOnePass } from '../sql-text'
import { watchPrepared } from '../watch'
import type { AuditTable } from './audit'
import { mysqlClassifier, mysqlTimeout } from './classify'
import { type FilesTable, filesStore } from './files'
import { type InboxTable, inboxStore } from './inbox'
import { mysqlNotifications, type NotificationTables } from './notifications'
import { type OutboxTable, outboxStore } from './outbox'
import { rowsOf } from './rows'
import { type SagaTable, sagaStore } from './sagas'

/** What the plugin needs from a Drizzle MySQL client (`drizzle-orm/mysql2`). */
export interface DrizzleClient {
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>
  execute(query: SQL): PromiseLike<unknown>
  /** Drizzle's own metadata; `fullSchema` maps column names to your schema's property names. */
  readonly _?: { readonly fullSchema?: Record<string, unknown> }
}

/** Options of `drizzle()` for MySQL and MariaDB. */
export interface DrizzleOptions {
  /** The table made by `outboxTable()`: events emitted inside `transaction()` survive a crash. */
  outbox?: OutboxTable
  /** The table made by `inboxTable()`: a message from a broker delivered twice runs once. */
  inbox?: InboxTable
  /** The table made by `filesTable()`: every stored file gets a row, and unkept files are deleted after 24 hours. */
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

/** A MySQL lock name is at most 64 characters, so long keys are hashed. */
const lockName = (key: string) =>
  key.length <= 64 ? key : createHash('sha1').update(key).digest('hex')

/**
 * Connects your Drizzle MySQL or MariaDB database to the app, so `transaction()` knows which
 * database to use. Pass the `db` you wrapped with `database()`. Add it in `app.ts` before the
 * modules that use it.
 *
 * Needs MySQL 8.0+ or MariaDB 10.6+. Cron locks use `GET_LOCK`, held on one connection until the
 * job ends. Times in the outbox and files tables are UTC.
 *
 * @example
 * // src/database/db.ts
 * import { drizzle } from 'drizzle-orm/mysql2'
 * export const db = database(drizzle({ client: pool, schema, mode: 'default' }))
 *
 * // src/app.ts
 * import { drizzle } from '@temenosjs/drizzle/mysql'
 * export const app = createApp().use(drizzle(db)).use(loanRoutes)
 */
export function drizzle(db: DrizzleClient, options: DrizzleOptions = {}) {
  watchPrepared(MySqlPreparedQuery)
  writeSqlInOnePass()
  const ping = async () => {
    await db.execute(sql`select 1`)
  }
  return definePlugin({
    name: 'drizzle',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        transaction: (fn, outer) => ((outer as DrizzleClient | undefined) ?? db).transaction(fn),
        ping,
        // GET_LOCK belongs to a connection, so take and release it inside one transaction
        async tryLock(key, work) {
          const name = lockName(key)
          return db.transaction(async (tx) => {
            const run = tx as { execute(query: SQL): PromiseLike<unknown> }
            const [row] = rowsOf(await run.execute(sql`select get_lock(${name}, 0) as locked`))
            if (Number(row?.locked) !== 1) return false
            try {
              await work()
            } finally {
              await run.execute(sql`select release_lock(${name})`)
            }
            return true
          })
        },
        ...(options.outbox ? { outbox: outboxStore(db, options.outbox) } : {}),
        ...(options.inbox ? { inbox: inboxStore(db, options.inbox) } : {}),
        ...(options.files ? { files: filesStore(db, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(db, options.audit) } : {}),
        ...(options.sagas ? { sagas: sagaStore(db, options.sagas) } : {}),
        ...(options.notifications
          ? { notifications: mysqlNotifications(db, options.notifications) }
          : {}),
        classify: mysqlClassifier(() => db._?.fullSchema),
        // max_execution_time / lock waits → 503 DATABASE_TIMEOUT; the pool's figures on /metrics
        timeout: mysqlTimeout,
        pool: () => readPool(driverClient(db)),
      }),
    health: ping,
  })()
}
