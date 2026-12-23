import type { EntityManager, MikroORM } from '@mikro-orm/postgresql'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { mikroOrmClassifier } from './classify'
import { managersOf } from './join'
import {
  auditStore,
  filesStore,
  lockInTransaction,
  outboxStore,
  poolFigures,
  postgresTimeout,
  type Sql,
} from './postgres'
import { watchPool } from './watch-pg'

/** Options of `mikroOrm()`. */
export interface MikroOrmOptions {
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
 * Connects your MikroORM instance to the app. `orm.em` then stands for the entity manager of the
 * current request or job, and inside `transaction()` for the transaction's, so you import `orm`
 * anywhere and never fork or pass a manager. Changes are written by `orm.em.flush()`, and at the end of
 * `transaction()` by itself. Add it in `app.ts` before the modules that use it. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const orm = new MikroORM({ clientUrl: env.DATABASE_URL, entities: [Book] })
 *
 * // src/app.ts
 * import { mikroOrm } from '@temenosjs/mikro-orm'
 * export const app = createApp().use(mikroOrm(orm)).use(loanRoutes)
 */
// biome-ignore lint/suspicious/noExplicitAny: whatever manager and entities the app chose
export function mikroOrm(orm: MikroORM<any, any>, options: MikroOrmOptions = {}) {
  const driver = orm.config.getDriver().constructor.name
  if (driver !== 'PostgreSqlDriver') {
    throw new Error(
      `mikroOrm() works with Postgres for now, and this instance uses ${driver}. For MySQL or SQLite use @temenosjs/drizzle; for MongoDB use @temenosjs/mongoose or @temenosjs/mongodb.`,
    )
  }
  const { active, transaction } = managersOf(orm)

  const sql: Sql = async (tx, text, values) => {
    const em = (tx as EntityManager | undefined) ?? active() ?? (orm.em as EntityManager)
    // MikroORM writes parameters as `?`, in the order of the text
    const params: unknown[] = []
    const query = text.replace(/\$(\d+)/g, (_, n) => {
      params.push(values[Number(n) - 1])
      return '?'
    })
    const result = (await em
      .getConnection()
      .execute(query, params, 'run', em.getTransactionContext())) as unknown as {
      rows?: Record<string, unknown>[]
      affectedRows?: number
    }
    return { rows: result.rows ?? [], count: result.affectedRows ?? 0 }
  }
  const ping = async () => {
    await orm.em.getConnection().execute('select 1')
  }
  /** The `pg` pool, known once connected. */
  let pool: unknown

  return definePlugin({
    name: 'mikro-orm',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    async onStart() {
      await ping()
      pool = await (
        orm.em.getConnection() as unknown as { getNativeClient(): Promise<unknown> }
      ).getNativeClient()
      watchPool(pool)
    },
    setup: ({ provide }) =>
      provide(Database, {
        client: orm,
        transaction: (fn, outer) =>
          transaction(async (em) => fn(em), outer as EntityManager | undefined),
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws.
        // Not `transactional()`: that would make `work` itself part of the lock's transaction.
        async tryLock(key, work) {
          const em = orm.em.fork({ disableContextResolution: true }) as EntityManager
          await em.begin()
          try {
            if (!(await lockInTransaction(sql, em, key))) return false
            await work()
            return true
          } finally {
            await em.rollback()
          }
        },
        ...(options.outbox ? { outbox: outboxStore(sql, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(sql, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(sql, options.audit) } : {}),
        classify: mikroOrmClassifier,
        // statement_timeout / lock_timeout → 503 DATABASE_TIMEOUT
        timeout: postgresTimeout,
        pool: () => poolFigures(pool),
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
