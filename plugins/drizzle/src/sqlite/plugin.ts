import { type SQL, sql } from 'drizzle-orm'
import { SQLitePreparedQuery } from 'drizzle-orm/sqlite-core'
import { Database, definePlugin } from 'temenos'
import { auditStore } from '../audit-store'
import { filesCleanup } from '../plugin'
import { writeSqlInOnePass } from '../sql-text'
import { watchPrepared, watchSync } from '../watch'
import type { AuditTable } from './audit'
import { sqliteClassifier } from './classify'
import { type FilesTable, filesStore } from './files'
import { type InboxTable, inboxStore } from './inbox'
import { type NotificationTables, sqliteNotifications } from './notifications'
import { type OutboxTable, outboxStore } from './outbox'
import type { Executor } from './rows'
import { type SagaTable, sagaStore } from './sagas'

/** What the plugin needs from a Drizzle SQLite client (`drizzle-orm/bun-sqlite` or `drizzle-orm/libsql`). */
export interface DrizzleClient extends Executor {
  /** Drizzle's own metadata; `fullSchema` maps column names to your schema's property names. */
  readonly _?: { readonly fullSchema?: Record<string, unknown> }
}

/** Options of `drizzle()` for SQLite. */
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

/** A `bun:sqlite` database: Drizzle runs its transactions synchronously, so they are handled here. */
interface BunDatabase {
  readonly filename: string
  query: unknown
  exec(sql: string): void
  close(): void
}

type AsyncTransactions = {
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>
}

const WAL = 'pragma journal_mode = wal'
const PRAGMAS = ['pragma foreign_keys = on']

const bunDatabaseOf = (db: unknown): BunDatabase | undefined => {
  const client = (db as { $client?: Partial<BunDatabase> }).$client
  return client &&
    typeof client.filename === 'string' &&
    typeof client.query === 'function' &&
    typeof client.exec === 'function'
    ? (client as BunDatabase)
    : undefined
}

/** Runs `fn` between `begin` and `commit` on one client; any throw rolls back. */
async function inTransaction<T>(client: Executor, fn: (tx: unknown) => Promise<T>): Promise<T> {
  // `immediate` takes the write lock now, so two transactions never deadlock on upgrading it
  await client.run(sql`begin immediate`)
  try {
    const result = await fn(client)
    await client.run(sql`commit`)
    return result
  } catch (error) {
    await Promise.resolve(client.run(sql`rollback`)).catch(() => undefined)
    throw error
  }
}

const depths = new WeakMap<object, number>()

/** A nested transaction: a savepoint on the connection the outer transaction holds. */
async function inSavepoint<T>(client: Executor, fn: (tx: unknown) => Promise<T>): Promise<T> {
  const depth = (depths.get(client) ?? 0) + 1
  depths.set(client, depth)
  const name = sql.raw(`temenos_sp${depth}`)
  await client.run(sql`savepoint ${name}`)
  try {
    const result = await fn(client)
    await client.run(sql`release ${name}`)
    return result
  } catch (error) {
    await Promise.resolve(client.run(sql`rollback to ${name}`)).catch(() => undefined)
    await Promise.resolve(client.run(sql`release ${name}`)).catch(() => undefined)
    throw error
  } finally {
    depths.set(client, depth - 1)
  }
}

/** One transaction at a time, for a database that has a single connection (`:memory:`). */
function serial() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work)
    tail = next.catch(() => undefined)
    return next
  }
}

/**
 * Connects your Drizzle SQLite database to the app, so `transaction()` knows which database to
 * use. Pass the `db` you wrapped with `database()`. Add it in `app.ts` before the modules that use it.
 *
 * Works with `bun:sqlite` (`drizzle-orm/bun-sqlite`) and libsql / Turso (`drizzle-orm/libsql`):
 * - **libsql** runs transactions on their own connection, with savepoints for nested ones. A remote
 *   (Turso) server handles concurrent transactions itself.
 * - **bun:sqlite** opens a connection per transaction for a database file (in WAL mode), so
 *   concurrent requests never end up inside each other's transaction. A `:memory:` database has one
 *   connection, so its transactions run one at a time: fine for tests, not for a busy server.
 * - On a local file, transactions queue behind each other, and a plain write made while another
 *   request's transaction is open fails at once with `SQLITE_BUSY` (SQLite has one writer, and
 *   waiting for it would freeze the process). Reads are not affected. Do your writes in `transaction()`.
 *
 * SQLite has no cross-process lock, so this plugin does not provide `tryLock`: cron jobs run on
 * every instance (a warning says so at the first one). Foreign keys are switched on for you.
 *
 * @example
 * // src/database/db.ts
 * import { Database } from 'bun:sqlite'
 * import { drizzle } from 'drizzle-orm/bun-sqlite'
 * export const db = database(drizzle(new Database('app.db'), { schema }))
 *
 * // src/app.ts
 * import { drizzle } from '@temenosjs/drizzle/sqlite'
 * export const app = createApp().use(drizzle(db)).use(loanRoutes)
 */
export function drizzle(db: DrizzleClient, options: DrizzleOptions = {}) {
  watchPrepared(SQLitePreparedQuery)
  writeSqlInOnePass()
  watchSync(db)
  const ping = async () => {
    await db.all(sql`select 1`)
  }
  const bun = bunDatabaseOf(db)
  const file = bun && bun.filename !== '' && bun.filename !== ':memory:' ? bun.filename : undefined
  // `bun:sqlite` and a local libsql file run inside this process and block it while they wait, so
  // SQLite's own busy wait would freeze the loop (and the transaction everyone waits for). Their
  // transactions take turns here instead. A remote libsql / Turso server needs no such queue.
  const local = bun
    ? true
    : (db as { $client?: { protocol?: string } }).$client?.protocol === 'file'
  const oneAtATime = serial()

  /** A plain Drizzle client over a `bun:sqlite` connection (never the `database()` wrapper itself). */
  const clientOver = async (connection: BunDatabase): Promise<Executor> => {
    const { drizzle: bunDrizzle } = await import('drizzle-orm/bun-sqlite')
    const schema = db._?.fullSchema
    return bunDrizzle(connection as never, schema ? { schema } : {}) as unknown as Executor
  }

  /** A new connection to the same file, for one transaction. */
  const connect = async () => {
    const { Database: Sqlite } = await import('bun:sqlite')
    const connection = new Sqlite(file as string)
    for (const pragma of [WAL, ...PRAGMAS]) connection.exec(pragma)
    return { client: await clientOver(connection as unknown as BunDatabase), connection }
  }

  // the one connection of an in-memory database, as a client of its own: a transaction hands
  // its client to the code inside it, and that must not be the wrapper around `db`
  let shared: Promise<Executor> | undefined

  const topLevel = async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    if (!bun) {
      const run = () => (db as unknown as AsyncTransactions).transaction(fn)
      return local ? oneAtATime(run) : run()
    }
    if (!file) {
      shared ??= clientOver(bun)
      const client = await shared
      return oneAtATime(() => inTransaction(client, fn))
    }
    return oneAtATime(async () => {
      const { client, connection } = await connect()
      try {
        return await inTransaction(client, fn)
      } finally {
        connection.close()
      }
    })
  }

  return definePlugin({
    name: 'drizzle',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    async setup({ provide }) {
      // SQLite ignores foreign keys unless asked; WAL lets readers and the one writer work together.
      // One statement per call: `bun:sqlite` runs only the first statement of a string.
      for (const pragma of [...(local && (file || !bun) ? [WAL] : []), ...PRAGMAS]) {
        await db.run(sql.raw(pragma))
      }
      provide(Database, {
        client: db,
        transaction: <T>(fn: (tx: unknown) => Promise<T>, outer?: unknown): Promise<T> => {
          if (!outer) return topLevel(fn)
          // libsql nests natively; bun:sqlite (sync in Drizzle) is nested by hand
          return bun
            ? inSavepoint(outer as Executor, fn)
            : (outer as unknown as AsyncTransactions).transaction(fn)
        },
        ping,
        ...(options.outbox ? { outbox: outboxStore(db, options.outbox) } : {}),
        ...(options.inbox ? { inbox: inboxStore(db, options.inbox) } : {}),
        ...(options.files ? { files: filesStore(db, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(db, options.audit) } : {}),
        ...(options.sagas ? { sagas: sagaStore(db, options.sagas) } : {}),
        ...(options.notifications
          ? { notifications: sqliteNotifications(db, options.notifications) }
          : {}),
        classify: sqliteClassifier(() => db._?.fullSchema),
      })
    },
    health: ping,
  })()
}
