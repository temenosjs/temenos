import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { prismaClassifier, prismaTimeout } from './classify'
import {
  isPrisma8,
  type Prisma8ClientLike,
  type PrismaClientLike,
  prisma8Raw,
  type RawExecutor,
  type RawSource,
} from './client'
import { auditStore, filesStore, outboxStore } from './stores'
import { watchAdapter } from './watch'
import { watchPool } from './watch-pg'

export type { Prisma8ClientLike, PrismaClientLike, RawExecutor }

/** Options of `prisma()`. */
export interface PrismaOptions {
  /**
   * The table the outbox model maps to (`outbox_events` in the docs' `schema.prisma`). With it,
   * events emitted inside `transaction()` are stored with your data and survive a crash; without it
   * they are delivered from memory only.
   */
  outbox?: string
  /**
   * The table the files model maps to (`files`). With it every stored file gets a row, and files
   * stored but never kept are deleted after 24 hours.
   */
  files?: string
  /**
   * The table the audit log goes to (`audit_log` in the guide's `schema.prisma`). With it `audit.record()`
   * writes who changed what in the same transaction as the change.
   */
  audit?: string
  /**
   * How long a transaction may run (`timeout`) and wait for a connection (`maxWait`), in ms. Prisma 7
   * stops at 5000 and 2000 unless you set them. Prisma 8 has no limit of its own, and takes the wait
   * from the connection pool, so `maxWait` does nothing there.
   */
  transaction?: { maxWait?: number; timeout?: number }
  /**
   * The node-postgres `Pool` your Prisma 8 client was made with (`postgres({ contract, pg: pool })`).
   * With it `/metrics` shows the pool's open, idle and waiting connections, and slow and repeated
   * queries are logged.
   */
  pool?: PgPoolLike
  /** How long a cron job may hold its lock, in ms (default 10 minutes). */
  lockTimeoutMs?: number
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
 * Connects your Prisma client to the app, so `transaction()` knows which database to use. Wrap the
 * client with `database()` so queries inside `transaction()` use it automatically. Add it in `app.ts`
 * before the modules that use it. Takes a client of Prisma 8 or 7. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const pool = new Pool({ connectionString: env.DATABASE_URL, statement_timeout: 30_000 })
 * export const db = database(postgres({ contract, pg: pool }))
 *
 * // src/app.ts
 * import { prisma } from '@temenosjs/prisma'
 * export const app = createApp().use(prisma(db, { pool })).use(loanRoutes)
 */
export function prisma(client: PrismaClientLike | Prisma8ClientLike, options: PrismaOptions = {}) {
  const { raw, begin } = versionOf(client, options.transaction)
  const { pool } = options
  const ping = async () => {
    await raw().$queryRawUnsafe('select 1 as ok')
  }

  let savepoints = 0
  watchAdapter(client)
  watchPool(pool)

  return definePlugin({
    name: 'prisma',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    setup: ({ provide }) =>
      provide(Database, {
        client,
        async transaction(fn, outer) {
          if (outer === undefined) return begin(fn)
          // A savepoint made here, on the handle that is open. Prisma 7 has no nested transaction, and
          // the one of Prisma 8 has a handle of its own, which refuses statements that are still on
          // their way when it ends (events delivered in a rollback test).
          const on = raw(outer)
          const name = `temenos_sp_${++savepoints}`
          await on.$executeRawUnsafe(`SAVEPOINT ${name}`)
          try {
            const result = await fn(outer)
            await on.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`)
            return result
          } catch (error) {
            await on.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => {})
            await on.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`).catch(() => {})
            throw error
          }
        },
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws
        tryLock: (key, work) =>
          begin(
            async (tx) => {
              const rows = await raw(tx).$queryRawUnsafe<{ locked: unknown }[]>(
                'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as locked',
                key,
              )
              if (rows[0]?.locked !== true) return false
              await work()
              return true
            },
            { timeout: options.lockTimeoutMs ?? 10 * 60 * 1000 },
          ),
        ...(options.outbox ? { outbox: outboxStore(raw, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(raw, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(raw, options.audit) } : {}),
        classify: prismaClassifier,
        timeout: prismaTimeout,
        ...(pool && {
          pool: () => ({
            open: pool.totalCount,
            idle: pool.idleCount,
            waiting: pool.waitingCount,
            ...(typeof pool.options?.max === 'number' && { max: pool.options.max }),
          }),
        }),
      }),
    health: ping,
  })()
}

/** Opens a transaction of the client itself. */
type Begin = <T>(fn: (tx: unknown) => Promise<T>, limits?: { timeout?: number }) => Promise<T>

/** The two things that differ between the versions: raw SQL, and how a transaction begins. */
function versionOf(
  client: PrismaClientLike | Prisma8ClientLike,
  limits: PrismaOptions['transaction'],
): { raw: RawSource; begin: Begin } {
  if (!isPrisma8(client)) {
    return {
      raw: (tx) => (tx as RawExecutor | undefined) ?? client,
      begin: (fn, own = limits) => client.$transaction(fn, own),
    }
  }
  const { timeout } = limits ?? {}
  return {
    raw: prisma8Raw(client),
    begin: (fn, own = timeout === undefined ? undefined : { timeout }) =>
      client.transaction(fn, own),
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
