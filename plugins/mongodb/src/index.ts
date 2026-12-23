import { randomUUID } from 'node:crypto'
import type { ClientSession, Db, Document } from 'mongodb'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { mongoClassifier, mongoTimeout } from './classify'
import { CORE, mongoDatabase, RAW } from './session'
import { auditStore, filesStore, outboxStore } from './stores'
import { watchCollections } from './watch'

export { mongoDatabase }

/** Options of `mongodb()`. */
export interface MongoOptions {
  /**
   * The outbox collection (for example `outbox_events`). With it, events emitted inside
   * `transaction()` are stored with your data and survive a crash; without it they are delivered
   * from memory only. Created for you, with its index.
   */
  outbox?: string
  /**
   * The files collection (for example `files`). With it every stored file gets a document, and files
   * stored but never kept are deleted after 24 hours.
   */
  files?: string
  /**
   * The collection the audit log goes to (for example `audit_log`). With it `audit.record()` writes
   * who changed what in the same transaction as the change. Created for you, with its indexes.
   */
  audit?: string
  /** How long a cron lock is held at most if the instance that took it dies. Default 10 minutes. */
  lockTimeoutMs?: number
}

const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000
const LOCKS = 'temenos_locks'

/**
 * Connects your MongoDB database to the app, so `transaction()` knows which database to use. Wrap the
 * `Db` with `mongoDatabase()` so collection calls inside `transaction()` join it. Add it
 * in `app.ts` before the modules that use it.
 *
 * Transactions need a replica set (or Atlas); a standalone server refuses them. MongoDB has no
 * savepoints: a `transaction()` inside another one joins it, and an error inside a transaction
 * aborts the whole thing.
 *
 * @example
 * // src/database/db.ts
 * const client = new MongoClient(env.MONGODB_URL)
 * export const db = mongoDatabase(client.db())
 *
 * // src/app.ts
 * import { mongodb } from '@temenosjs/mongodb'
 * export const app = createApp().use(mongodb(db, { outbox: 'outbox_events' })).use(loanRoutes)
 */
export function mongodb(db: Db, options: MongoOptions = {}) {
  const wrapper = mongoDatabase(db)
  const client = (wrapper as unknown as Record<symbol, Db>)[CORE] as Db
  const raw = (wrapper as unknown as Record<symbol, Db>)[RAW] as Db
  watchCollections(raw.collection(LOCKS))
  const lockMs = options.lockTimeoutMs ?? 10 * 60 * 1000
  const ping = async () => {
    await raw.command({ ping: 1 })
  }

  return definePlugin({
    name: 'mongodb',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    async onStart() {
      if (options.outbox)
        await raw
          .collection(options.outbox)
          .createIndex({ deliveredAt: 1, failedAt: 1, nextAttemptAt: 1 }, { name: 'temenos_claim' })
      if (options.files)
        await raw
          .collection(options.files)
          .createIndex({ confirmedAt: 1, createdAt: 1 }, { name: 'temenos_pending' })
      if (options.audit)
        await raw.collection(options.audit).createIndexes([
          { key: { targetType: 1, targetId: 1, _id: -1 }, name: 'temenos_target' },
          { key: { actorId: 1, _id: -1 }, name: 'temenos_actor' },
          { key: { tenantId: 1, _id: -1 }, name: 'temenos_tenant' },
          { key: { createdAt: 1 }, name: 'temenos_created' },
        ])
    },
    setup: ({ provide }) =>
      provide(Database, {
        client,
        async transaction(fn, outer) {
          // MongoDB has no savepoints: an inner transaction() is part of the outer one
          if (outer !== undefined) return fn(outer)
          const session = raw.client.startSession()
          try {
            session.startTransaction()
            const result = await fn(session)
            await session.commitTransaction()
            return result
          } catch (error) {
            if (session.inTransaction()) await session.abortTransaction().catch(() => {})
            throw error
          } finally {
            await session.endSession().catch(() => {})
          }
        },
        ping,
        // a document with an expiry: taking it fails with a duplicate key while another instance holds it
        async tryLock(key, work) {
          const locks = raw.collection<Document>(LOCKS)
          const now = Date.now()
          const token = randomUUID()
          try {
            await locks.updateOne(
              { _id: key as never, expiresAt: { $lt: new Date(now) } },
              { $set: { token, expiresAt: new Date(now + lockMs) } },
              { upsert: true },
            )
          } catch (error) {
            if (mongoClassifier(error)?.kind === 'unique') return false
            throw error
          }
          try {
            await work()
          } finally {
            await locks.deleteOne({ _id: key as never, token }).catch(() => {})
          }
          return true
        },
        ...(options.outbox ? { outbox: outboxStore(raw, options.outbox) } : {}),
        ...(options.files ? { files: filesStore(raw, options.files) } : {}),
        ...(options.audit ? { audit: auditStore(raw, options.audit) } : {}),
        classify: mongoClassifier,
        timeout: mongoTimeout,
      }),
    health: ping,
  })()
}

export type { ClientSession }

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
