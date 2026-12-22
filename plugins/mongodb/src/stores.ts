import type { ClientSession, Db, Document } from 'mongodb'
import type { FileRecord, FilesStore, OutboxEntry, OutboxStore } from 'temenos'

/** A collection name goes to the server as is; keep it to plain names. */
export function checkCollection(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) {
    throw new Error(`mongodb(): "${name}" is not a plain collection name`)
  }
  return name
}

const entryOf = (doc: Document): OutboxEntry => ({
  id: String(doc._id),
  name: String(doc.name),
  payload: doc.payload,
  requestId: (doc.requestId as string | null) ?? null,
  userId: (doc.userId as string | null) ?? null,
  tenantId: (doc.tenantId as string | null | undefined) ?? null,
  attempts: Number(doc.attempts),
  done: (doc.done as string[]) ?? [],
})

const sessionOf = (tx: unknown) => (tx ? { session: tx as ClientSession } : {})

/**
 * The store `emit()` uses: one document per event. A claim is one atomic `findOneAndUpdate`, so two
 * instances never take the same event.
 */
export function outboxStore(db: Db, name: string): OutboxStore {
  const events = db.collection<Document>(checkCollection(name))
  return {
    async write(tx, entry) {
      const now = new Date()
      await events.insertOne(
        {
          _id: entry.id as never,
          name: entry.name,
          payload: entry.payload,
          requestId: entry.requestId,
          userId: entry.userId,
          tenantId: entry.tenantId ?? null,
          attempts: 0,
          done: [],
          createdAt: now,
          nextAttemptAt: now,
          lockedUntil: null,
          deliveredAt: null,
          failedAt: null,
          lastError: null,
        },
        sessionOf(tx),
      )
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const claimed: OutboxEntry[] = []
      while (claimed.length < limit) {
        const now = new Date()
        const doc = await events.findOneAndUpdate(
          {
            deliveredAt: null,
            failedAt: null,
            name: { $in: names },
            nextAttemptAt: { $lte: now },
            $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
            ...(ids?.length ? { _id: { $in: ids as never[] } } : {}),
            // an event claimed in this call is locked, so it never matches again
          },
          { $inc: { attempts: 1 }, $set: { lockedUntil: new Date(now.getTime() + leaseMs) } },
          { sort: { nextAttemptAt: 1, createdAt: 1 }, returnDocument: 'after' },
        )
        if (!doc) break
        claimed.push(entryOf(doc))
      }
      return claimed
    },
    async complete(id) {
      await events.updateOne(
        { _id: id as never },
        { $set: { deliveredAt: new Date(), lockedUntil: null, lastError: null } },
      )
    },
    async retry(id, { done, error, retryAt }) {
      await events.updateOne(
        { _id: id as never },
        { $set: { done, lastError: error, nextAttemptAt: retryAt, lockedUntil: null } },
      )
    },
    async fail(id, { done, error }) {
      await events.updateOne(
        { _id: id as never },
        { $set: { done, lastError: error, failedAt: new Date(), lockedUntil: null } },
      )
    },
    deadLetters: {
      async list({ limit }) {
        const docs = await events
          .find({ failedAt: { $type: 'date' } })
          .sort({ failedAt: -1, _id: 1 })
          .limit(limit)
          .toArray()
        return docs.map((doc) => ({
          ...entryOf(doc),
          error: String(doc.lastError ?? ''),
          failedAt: doc.failedAt as Date,
        }))
      },
      count: () => events.countDocuments({ failedAt: { $type: 'date' } }),
      async retry(id) {
        const { modifiedCount } = await events.updateOne(
          { _id: id as never, failedAt: { $type: 'date' } },
          { $set: { failedAt: null, attempts: 0, lockedUntil: null, nextAttemptAt: new Date() } },
        )
        return modifiedCount > 0
      },
      async discard(id) {
        const { deletedCount } = await events.deleteOne({
          _id: id as never,
          failedAt: { $type: 'date' },
        })
        return deletedCount > 0
      },
    },
    async prune({ olderThan, limit }) {
      const old = await events
        .find({ deliveredAt: { $lt: olderThan } }, { projection: { _id: 1 } })
        .limit(limit)
        .toArray()
      if (old.length > 0) await events.deleteMany({ _id: { $in: old.map((e) => e._id) } })
      return old.length
    },
  }
}

/** The store `storage` uses: one document per stored file, keyed by the file's key. */
export function filesStore(db: Db, name: string): FilesStore {
  const files = db.collection<Document>(checkCollection(name))
  return {
    async record(file: FileRecord) {
      await files.updateOne(
        { _id: file.key as never },
        {
          $setOnInsert: {
            size: file.size,
            contentType: file.contentType,
            private: file.private,
            pii: file.pii,
            ownerType: file.owner?.type ?? null,
            ownerId: file.owner?.id ?? null,
            createdAt: new Date(),
            confirmedAt: null,
          },
        },
        { upsert: true },
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      await files.updateMany(
        { _id: { $in: [...keys] as never[] }, confirmedAt: null },
        { $set: { confirmedAt: new Date() } },
      )
    },
    async remove(key) {
      await files.deleteOne({ _id: key as never })
    },
    async pending({ olderThan, limit }) {
      const found = await files
        .find({ confirmedAt: null, createdAt: { $lt: olderThan } })
        .sort({ createdAt: 1 })
        .limit(limit)
        .toArray()
      return found.map((f) => String(f._id))
    },
  }
}
