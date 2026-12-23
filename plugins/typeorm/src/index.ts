import { cron, Database, definePlugin, provider, storage } from 'temenos'
import type { DataSource, QueryRunner } from 'typeorm'
import { joinTransactions } from './join'
import {
  auditStore,
  filesStore,
  lockInTransaction,
  outboxStore,
  poolFigures,
  postgresClassifier,
  postgresTimeout,
  type Sql,
} from './postgres'
import { watchPool } from './watch-pg'

/** Options of `typeorm()`. */
export interface TypeOrmOptions {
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
 * Connects your TypeORM data source to the app, so `transaction()` knows which database to use.
 * Repositories, `db.manager`, query builders and `BaseEntity` methods used inside it join by
 * themselves. The data source is connected when the app starts. Add it in `app.ts` before the
 * modules that use it. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const db = new DataSource({ type: 'postgres', url: env.DATABASE_URL, entities: [Book] })
 *
 * // src/app.ts
 * import { typeorm } from '@temenosjs/typeorm'
 * export const app = createApp().use(typeorm(db)).use(loanRoutes)
 */
export function typeorm(db: DataSource, options: TypeOrmOptions = {}) {
  if (db.options.type !== 'postgres') {
    throw new Error(
      `typeorm() works with Postgres for now, and this data source is for '${db.options.type}'. For MySQL or SQLite use @temenosjs/drizzle; for MongoDB use @temenosjs/mongoose or @temenosjs/mongodb.`,
    )
  }
  const active = joinTransactions(db)

  /** Runs `work` on a connection of its own, returned to the pool afterwards. */
  const onOwn = async <T>(work: (runner: QueryRunner) => Promise<T>): Promise<T> => {
    const runner = db.createQueryRunner()
    try {
      return await work(runner)
    } finally {
      await runner.release()
    }
  }
  const sql: Sql = async (tx, text, values) => {
    const run = async (runner: QueryRunner) => {
      const result = await runner.query(text, values, true)
      return { rows: result.records ?? [], count: result.affected ?? 0 }
    }
    const runner = (tx as QueryRunner | undefined) ?? active()
    return runner ? run(runner) : onOwn(run)
  }
  /** `BEGIN`, or a savepoint when `runner` has a transaction open already. */
  const inTransaction = <T>(runner: QueryRunner, work: () => Promise<T>): Promise<T> =>
    runner.manager.transaction(work)

  const ping = async () => {
    await onOwn((runner) => runner.query('select 1'))
  }

  return definePlugin({
    name: 'typeorm',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    async onStart() {
      await connect(db)
      watchPool((db.driver as { master?: unknown }).master)
    },
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        async transaction(fn, outer) {
          if (outer) return inTransaction(outer as QueryRunner, () => fn(outer))
          await connect(db)
          return onOwn((runner) => inTransaction(runner, () => fn(runner)))
        },
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws
        tryLock: (key, work) =>
          onOwn((runner) =>
            inTransaction(runner, async () => {
              if (!(await lockInTransaction(sql, runner, key))) return false
              await work()
              return true
            }),
          ),
        ...(options.outbox ? { outbox: outboxStore(sql, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(sql, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(sql, options.audit) } : {}),
        classify: postgresClassifier,
        // statement_timeout / lock_timeout → 503 DATABASE_TIMEOUT
        timeout: postgresTimeout,
        pool: () => poolFigures((db.driver as { master?: unknown }).master),
      }),
    health: ping,
  })()
}

/** Connections being opened, so two apps on one data source (tests) open it once. */
const opening = new WeakMap<DataSource, Promise<unknown>>()

async function connect(db: DataSource): Promise<void> {
  if (db.isInitialized) return
  let started = opening.get(db)
  if (!started) {
    started = db.initialize().finally(() => opening.delete(db))
    opening.set(db, started)
  }
  await started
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
