import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { prismaClassifier, prismaTimeout } from './classify'
import { auditStore, filesStore, outboxStore, type RawExecutor } from './stores'
import { watchAdapter } from './watch'

/**
 * What the plugin needs from a Prisma client (a `PrismaClient` made with a driver adapter): interactive
 * transactions and raw queries. Both a client and a transaction handle have the raw methods.
 */
export interface PrismaClientLike extends RawExecutor {
  $transaction<T>(
    // biome-ignore lint/suspicious/noExplicitAny: Prisma's transaction handle type is generated per schema
    fn: (tx: any) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T>
}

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
   * Prisma ends an interactive transaction after `timeout` ms (its default is 5000) and waits
   * `maxWait` ms for a connection (default 2000). Set these for requests that do more.
   */
  transaction?: { maxWait?: number; timeout?: number }
  /** How long a cron job may hold its lock, in ms (default 10 minutes). */
  lockTimeoutMs?: number
}

const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Connects your Prisma client to the app, so `transaction()` knows which database to use. Wrap the
 * client with `database()` so queries inside `transaction()` use it automatically. Add it in `app.ts`
 * before the modules that use it. Postgres only for now.
 *
 * @example
 * // src/database/db.ts
 * export const db = database(new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) }))
 *
 * // src/app.ts
 * import { prisma } from '@temenosjs/prisma'
 * export const app = createApp().use(prisma(db)).use(loanRoutes)
 */
export function prisma(client: PrismaClientLike, options: PrismaOptions = {}) {
  const ping = async () => {
    await client.$queryRawUnsafe('select 1')
  }
  const txOptions = options.transaction
  let savepoints = 0
  watchAdapter(client)

  return definePlugin({
    name: 'prisma',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    setup: ({ provide }) =>
      provide(Database, {
        client,
        async transaction(fn, outer) {
          if (outer === undefined) {
            return client.$transaction((tx) => fn(tx), txOptions)
          }
          // Prisma has no nested transaction: a savepoint in the open one is the same thing
          const handle = outer as RawExecutor
          const name = `temenos_sp_${++savepoints}`
          await handle.$executeRawUnsafe(`SAVEPOINT ${name}`)
          try {
            const result = await fn(handle)
            await handle.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`)
            return result
          } catch (error) {
            await handle.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => {})
            await handle.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`).catch(() => {})
            throw error
          }
        },
        ping,
        // a transaction-level advisory lock: held until `work` ends, released even if it throws
        tryLock(key, work) {
          return client.$transaction(
            async (tx) => {
              const rows = await (tx as RawExecutor).$queryRawUnsafe<{ locked: unknown }[]>(
                'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as locked',
                key,
              )
              if (rows[0]?.locked !== true) return false
              await work()
              return true
            },
            { timeout: options.lockTimeoutMs ?? 10 * 60 * 1000 },
          )
        },
        ...(options.outbox ? { outbox: outboxStore(client, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(client, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(client, options.audit) } : {}),
        classify: prismaClassifier,
        timeout: prismaTimeout,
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
