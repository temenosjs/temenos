import type { mongo } from 'mongoose'
import type {
  AuditEntry,
  AuditFilter,
  AuditStore,
  FileRecord,
  FilesStore,
  OutboxEntry,
  OutboxStore,
} from 'temenos'

type ClientSession = mongo.ClientSession
type Document = mongo.Document
/** The driver's own database. It is there once the connection is open, so it is asked for on each use. */
export type DbOf = () => mongo.Db
/** The session of the transaction that is open now: operations join it, so rollback tests undo them. */
export type ActiveSession = () => ClientSession | undefined

/** A collection name goes to the server as is; keep it to plain names. */
export function checkCollection(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) {
    throw new Error(`mongoose(): "${name}" is not a plain collection name`)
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

const sessions =
  (active: ActiveSession) =>
  (tx?: unknown): { session?: ClientSession } => {
    const session = (tx as ClientSession | undefined) ?? active()
    return session ? { session } : {}
  }

/**
 * The store `emit()` uses: one document per event. A claim is one atomic `findOneAndUpdate`, so two
 * instances never take the same event.
 */
export function outboxStore(
  db: DbOf,
  name: string,
  active: ActiveSession = () => undefined,
): OutboxStore {
  const collection = checkCollection(name)
  const sessionOf = sessions(active)
  const events = () => db().collection<Document>(collection)
  return {
    async write(tx, entry) {
      const now = new Date()
      await events().insertOne(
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
        const doc = await events().findOneAndUpdate(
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
          { sort: { nextAttemptAt: 1, createdAt: 1 }, returnDocument: 'after', ...sessionOf() },
        )
        if (!doc) break
        claimed.push(entryOf(doc))
      }
      return claimed
    },
    async complete(id) {
      await events().updateOne(
        { _id: id as never },
        { $set: { deliveredAt: new Date(), lockedUntil: null, lastError: null } },
        sessionOf(),
      )
    },
    async retry(id, { done, error, retryAt }) {
      await events().updateOne(
        { _id: id as never },
        { $set: { done, lastError: error, nextAttemptAt: retryAt, lockedUntil: null } },
        sessionOf(),
      )
    },
    async fail(id, { done, error }) {
      await events().updateOne(
        { _id: id as never },
        { $set: { done, lastError: error, failedAt: new Date(), lockedUntil: null } },
        sessionOf(),
      )
    },
    deadLetters: {
      async list({ limit }) {
        const docs = await events()
          .find({ failedAt: { $type: 'date' } }, sessionOf())
          .sort({ failedAt: -1, _id: 1 })
          .limit(limit)
          .toArray()
        return docs.map((doc) => ({
          ...entryOf(doc),
          error: String(doc.lastError ?? ''),
          failedAt: doc.failedAt as Date,
        }))
      },
      count: () => events().countDocuments({ failedAt: { $type: 'date' } }, sessionOf()),
      async retry(id) {
        const { modifiedCount } = await events().updateOne(
          { _id: id as never, failedAt: { $type: 'date' } },
          { $set: { failedAt: null, attempts: 0, lockedUntil: null, nextAttemptAt: new Date() } },
          sessionOf(),
        )
        return modifiedCount > 0
      },
      async discard(id) {
        const { deletedCount } = await events().deleteOne(
          {
            _id: id as never,
            failedAt: { $type: 'date' },
          },
          sessionOf(),
        )
        return deletedCount > 0
      },
    },
    async prune({ olderThan, limit }) {
      const old = await events()
        .find({ deliveredAt: { $lt: olderThan } }, { projection: { _id: 1 }, ...sessionOf() })
        .limit(limit)
        .toArray()
      if (old.length > 0)
        await events().deleteMany({ _id: { $in: old.map((e) => e._id) } }, sessionOf())
      return old.length
    },
  }
}

/** Entries deleted per command, so a large clean-up does not run as one long one. */
const AUDIT_BATCH = 500

/** As the SQL databases keep it: JSON, so dates and ids inside are text and read back the same. */
const asJson = (value: unknown) => (value === null ? null : JSON.parse(JSON.stringify(value)))

/** The store `audit` uses: one document per entry, keyed by the entry's id. */
export function auditStore(
  db: DbOf,
  name: string,
  active: ActiveSession = () => undefined,
): AuditStore {
  const collection = checkCollection(name)
  const sessionOf = sessions(active)
  const log = () => db().collection<Document>(collection)
  const matching = (filter: AuditFilter): Document => {
    const { from, to, beforeId, ...equal } = filter
    return {
      ...Object.fromEntries(Object.entries(equal).filter(([, value]) => value !== undefined)),
      ...(from || to
        ? { createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } }
        : {}),
      ...(beforeId !== undefined ? { _id: { $lt: beforeId } } : {}),
    }
  }
  return {
    async write(tx, entries) {
      if (entries.length === 0) return
      const docs = entries.map(
        ({ id, target, changes, meta, ...rest }): Document => ({
          _id: id as never,
          ...rest,
          targetType: target?.type ?? null,
          targetId: target?.id ?? null,
          changes: asJson(changes),
          meta: asJson(meta),
        }),
      )
      if (sessionOf(tx).session || docs.length === 1) {
        await log().insertMany(docs, sessionOf(tx))
        return
      }
      // several documents are only written all or none inside a transaction
      await db().client.withSession((session) =>
        session.withTransaction(() => log().insertMany(docs, { session })),
      )
    },
    async list(tx, filter, limit) {
      const docs = await log()
        .find(matching(filter), sessionOf(tx))
        .sort({ _id: -1 })
        .limit(limit)
        .toArray()
      return docs.map(
        (doc): AuditEntry => ({
          id: String(doc._id),
          action: doc.action,
          actorId: doc.actorId,
          apiKeyId: doc.apiKeyId,
          target: doc.targetType === null ? null : { type: doc.targetType, id: doc.targetId },
          changes: doc.changes,
          meta: doc.meta,
          requestId: doc.requestId,
          ip: doc.ip,
          tenantId: doc.tenantId,
          createdAt: doc.createdAt,
        }),
      )
    },
    async deleteBefore(tx, date, filter) {
      let deleted = 0
      for (;;) {
        const old = await log()
          .find(
            { ...matching(filter), createdAt: { $lt: date } },
            { ...sessionOf(tx), projection: { _id: 1 } },
          )
          .sort({ createdAt: 1 })
          .limit(AUDIT_BATCH)
          .toArray()
        if (old.length > 0)
          await log().deleteMany({ _id: { $in: old.map((e) => e._id) } }, sessionOf(tx))
        deleted += old.length
        if (old.length < AUDIT_BATCH) return deleted
      }
    },
  }
}

/** The store `storage` uses: one document per stored file, keyed by the file's key. */
export function filesStore(
  db: DbOf,
  name: string,
  active: ActiveSession = () => undefined,
): FilesStore {
  const collection = checkCollection(name)
  const sessionOf = sessions(active)
  const files = () => db().collection<Document>(collection)
  return {
    async record(file: FileRecord) {
      await files().updateOne(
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
        { upsert: true, ...sessionOf() },
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      await files().updateMany(
        { _id: { $in: [...keys] as never[] }, confirmedAt: null },
        { $set: { confirmedAt: new Date() } },
        sessionOf(),
      )
    },
    async remove(key) {
      await files().deleteOne({ _id: key as never }, sessionOf())
    },
    async pending({ olderThan, limit }) {
      const found = await files()
        .find({ confirmedAt: null, createdAt: { $lt: olderThan } }, sessionOf())
        .sort({ createdAt: 1 })
        .limit(limit)
        .toArray()
      return found.map((f) => String(f._id))
    },
  }
}
