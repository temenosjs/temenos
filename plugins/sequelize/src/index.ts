import type { Sequelize, Transaction } from 'sequelize'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { sequelizeClassifier, sequelizeTimeout } from './classify'
import { joinTransactions } from './join'
import { auditStore, filesStore, lockInTransaction, outboxStore, type Sql } from './postgres'
import { watchClient } from './watch-pg'

/** Options of `sequelize()`. */
export interface SequelizeOptions {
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
}

const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Connects your Sequelize instance to the app, so `transaction()` knows which database to use.
 * Models, associations and `db.query()` used inside it join by themselves, with no `{ transaction }` to
 * pass. Add it in `app.ts` before the modules that use it. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const db = new Sequelize(env.DATABASE_URL, { logging: false })
 *
 * // src/app.ts
 * import { sequelize } from '@temenosjs/sequelize'
 * export const app = createApp().use(sequelize(db)).use(loanRoutes)
 */
export function sequelize(db: Sequelize, options: SequelizeOptions = {}) {
  if (db.getDialect() !== 'postgres') {
    throw new Error(
      `sequelize() works with Postgres for now, and this instance is for '${db.getDialect()}'. For MySQL or SQLite use @temenosjs/drizzle; for MongoDB use @temenosjs/mongoose or @temenosjs/mongodb.`,
    )
  }
  const { begin } = joinTransactions(db)
  // Sequelize has a pool of its own; its connections are node-postgres clients
  db.addHook('afterPoolAcquire', 'temenos-queries', (connection: object) => watchClient(connection))

  const sql: Sql = async (tx, text, values) => {
    // without `transaction` it joins the open one, as every query does
    const transaction = tx as Transaction | undefined
    const [rows, result] = (await db.query(text, {
      raw: true,
      ...(values.length > 0 && { bind: values }),
      ...(transaction && { transaction }),
    })) as [Record<string, unknown>[], { rowCount?: number } | undefined]
    return { rows: Array.isArray(rows) ? rows : [], count: result?.rowCount ?? 0 }
  }

  const outermost = async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    const tx = await begin()
    let result: T
    try {
      result = await work(tx)
    } catch (error) {
      // the reason it failed says more than a rollback that fails too (the connection is gone)
      await tx.rollback().catch(() => {})
      throw error
    }
    await tx.commit()
    return result
  }
  let savepoints = 0
  /** Sequelize never releases the savepoint of a nested transaction, so a failed statement in it goes unseen. */
  const nested = async <T>(tx: Transaction, work: (tx: Transaction) => Promise<T>): Promise<T> => {
    savepoints = (savepoints + 1) % Number.MAX_SAFE_INTEGER
    const name = `temenos_${savepoints}`
    const run = (statement: string) => db.query(`${statement} ${name}`, { transaction: tx })
    await run('savepoint')
    try {
      const result = await work(tx)
      await run('release savepoint')
      return result
    } catch (error) {
      await run('rollback to savepoint').catch(() => {})
      throw error
    }
  }

  const ping = async () => {
    await db.query('select 1', { transaction: null })
  }

  return definePlugin({
    name: 'sequelize',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    onStart: ping,
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        transaction: (fn, outer) =>
          outer
            ? nested(outer as Transaction, async (tx) => fn(tx))
            : outermost(async (tx) => fn(tx)),
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws
        tryLock: (key, work) =>
          outermost(async (tx) => {
            if (!(await lockInTransaction(sql, tx, key))) return false
            await work()
            return true
          }),
        ...(options.outbox ? { outbox: outboxStore(sql, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(sql, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(sql, options.audit) } : {}),
        classify: sequelizeClassifier,
        // statement_timeout / lock_timeout → 503 DATABASE_TIMEOUT
        timeout: sequelizeTimeout,
        pool: () => poolOf(db),
      }),
    health: ping,
  })()
}

/** Sequelize has a pool of its own (not node-postgres'), or one for reads and one for writes. */
function poolOf(db: Sequelize) {
  type Pool = Record<'size' | 'available' | 'waiting' | 'maxSize', unknown>
  const manager = db.connectionManager as unknown as { pool?: Pool & { write?: Pool } }
  const pool = manager.pool?.write ?? manager.pool
  if (typeof pool?.size !== 'number') return undefined
  return {
    open: pool.size,
    ...(typeof pool.available === 'number' && { idle: pool.available }),
    ...(typeof pool.waiting === 'number' && { waiting: pool.waiting }),
    ...(typeof pool.maxSize === 'number' && { max: pool.maxSize }),
  }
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
