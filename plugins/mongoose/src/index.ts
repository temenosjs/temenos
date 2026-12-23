import { randomUUID } from 'node:crypto'
import type { Connection, mongo } from 'mongoose'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { mongooseClassifier, mongooseTimeout } from './classify'
import { joinTransactions } from './join'
import { auditStore, filesStore, outboxStore } from './stores'
import { watchCollections } from './watch'

/** Options of `mongoose()`. */
export interface MongooseOptions {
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
 * Connects your Mongoose connection to the app, so `transaction()` knows which database to use.
 * Every model of the connection joins the open transaction by itself; you pass no session along.
 * The app waits for the connection and for the models' indexes when it starts. Add it in `app.ts`
 * before the modules that use it.
 *
 * Transactions need a replica set (or Atlas); a standalone server refuses them. MongoDB has no
 * savepoints: a `transaction()` inside another one joins it, and an error inside a transaction
 * aborts the whole thing.
 *
 * @example
 * // src/database/db.ts
 * export const db = createConnection(env.MONGODB_URL)
 *
 * // src/modules/books/books.schema.ts
 * export const Book = db.model('Book', new Schema({ title: { type: String, required: true } }))
 *
 * // src/app.ts
 * import { mongoose } from '@temenosjs/mongoose'
 * export const app = createApp().use(mongoose(db, { outbox: 'outbox_events' })).use(loanRoutes)
 */
export function mongoose(db: Connection, options: MongooseOptions = {}) {
  const active = joinTransactions(db)
  const raw = (): mongo.Db => {
    if (!db.db) throw new Error('the Mongoose connection is not open yet')
    return db.db
  }
  const lockMs = options.lockTimeoutMs ?? 10 * 60 * 1000
  const ping = async () => {
    await raw().command({ ping: 1 })
  }

  return definePlugin({
    name: 'mongoose',
    temenos: '^1',
    provides: Database,
    jobs: options.files ? [filesCleanup] : [],
    async onStart({ logger }) {
      await db.asPromise() // throws why, when it could not connect
      if (db.readyState === 0)
        throw new Error(
          'mongoose(): the connection was never opened. Open it where you make it: createConnection(env.MONGODB_URL), or mongoose.connect(env.MONGODB_URL) for the default connection.',
        )
      // Mongoose creates collections and indexes in the background. Waiting for it means that the
      // first transaction finds its collections, and that an index that failed is not missed.
      await Promise.all(
        Object.values(db.models).map((model) =>
          model.init().catch((error: unknown) => {
            logger.error(`the indexes of the model '${model.modelName}' could not be made`, {
              err: error,
            })
          }),
        ),
      )
      watchCollections(raw().collection(LOCKS))
      if (options.outbox)
        await raw()
          .collection(options.outbox)
          .createIndex({ deliveredAt: 1, failedAt: 1, nextAttemptAt: 1 }, { name: 'temenos_claim' })
      if (options.files)
        await raw()
          .collection(options.files)
          .createIndex({ confirmedAt: 1, createdAt: 1 }, { name: 'temenos_pending' })
      if (options.audit)
        await raw()
          .collection(options.audit)
          .createIndexes([
            { key: { targetType: 1, targetId: 1, _id: -1 }, name: 'temenos_target' },
            { key: { actorId: 1, _id: -1 }, name: 'temenos_actor' },
            { key: { tenantId: 1, _id: -1 }, name: 'temenos_tenant' },
            { key: { createdAt: 1 }, name: 'temenos_created' },
          ])
    },
    setup: ({ provide }) =>
      provide(Database, {
        client: db,
        async transaction(fn, outer) {
          // MongoDB has no savepoints: an inner transaction() is part of the outer one
          if (outer !== undefined) return fn(outer)
          const session = raw().client.startSession()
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
          const locks = raw().collection<mongo.Document>(LOCKS)
          const now = Date.now()
          const token = randomUUID()
          try {
            await locks.updateOne(
              { _id: key as never, expiresAt: { $lt: new Date(now) } },
              { $set: { token, expiresAt: new Date(now + lockMs) } },
              { upsert: true },
            )
          } catch (error) {
            if (mongooseClassifier(error)?.kind === 'unique') return false
            throw error
          }
          try {
            await work()
          } finally {
            await locks.deleteOne({ _id: key as never, token }).catch(() => {})
          }
          return true
        },
        ...(options.outbox ? { outbox: outboxStore(raw, options.outbox, active) } : {}),
        ...(options.files ? { files: filesStore(raw, options.files, active) } : {}),
        ...(options.audit ? { audit: auditStore(raw, options.audit, active) } : {}),
        classify: mongooseClassifier,
        timeout: mongooseTimeout,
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
