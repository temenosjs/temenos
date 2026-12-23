import type { ClientSession, Collection, Db, Document } from 'mongodb'
import { database as coreDatabase } from 'temenos'

/** Read off a `database()` wrapper: the open transaction of the request (see temenos' database.ts). */
const ACTIVE = Symbol.for('temenos.activeTransaction')
/** Our wrapper → the `database()` wrapper of core inside it (the key transactions are stored under). */
export const CORE = Symbol.for('temenos.mongodb.core')
/** Our wrapper → the plain `Db`. */
export const RAW = Symbol.for('temenos.mongodb.raw')

/** Where each collection method takes its options argument (the `session` goes there). */
const OPTIONS_AT: Record<string, number> = {
  insertOne: 1,
  insertMany: 1,
  bulkWrite: 1,
  updateOne: 2,
  updateMany: 2,
  replaceOne: 2,
  deleteOne: 1,
  deleteMany: 1,
  findOne: 1,
  find: 1,
  countDocuments: 1,
  estimatedDocumentCount: 0,
  distinct: 2,
  findOneAndDelete: 1,
  findOneAndReplace: 2,
  findOneAndUpdate: 2,
  aggregate: 1,
}

function withSession(method: string, args: unknown[], session: ClientSession): unknown[] {
  const at = OPTIONS_AT[method]
  if (at === undefined) return args
  const next = [...args]
  while (next.length < at) next.push(undefined)
  const given = next[at] as Record<string, unknown> | undefined
  // `{ session: undefined }` names no session: libraries on top of the driver pass it that way
  next[at] = given?.session ? given : { ...given, session }
  return next
}

/**
 * A collection that looks up the open transaction each time a method is used, not when the
 * collection was made: `const members = db.collection('members')` at the top of a file works in
 * and out of `transaction()`.
 */
function lazyCollection(
  collection: Collection,
  active: () => ClientSession | undefined,
): Collection {
  return new Proxy(collection, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (typeof value !== 'function') return value
      const session = active()
      if (session && typeof property === 'string' && property in OPTIONS_AT) {
        return (...args: unknown[]) => value.apply(target, withSession(property, args, session))
      }
      return value.bind(target)
    },
  })
}

/**
 * Wraps your MongoDB `Db` so every collection call inside `transaction()` joins the transaction
 * (the session is added for you), and behaves like the plain `Db` everywhere else.
 *
 * @example
 * const client = new MongoClient(env.MONGODB_URL)
 * export const db = mongoDatabase(client.db())
 * const members = db.collection<Member>('members')
 *
 * await transaction(async () => {
 *   await members.insertOne({ name: 'Ann' }) // runs in the transaction
 * })
 */
export function mongoDatabase(db: Db): Db {
  const existing = (db as unknown as Record<symbol, unknown>)[CORE]
  if (existing) return db
  const core = coreDatabase(db)
  const active = () =>
    (core as unknown as Record<symbol, unknown>)[ACTIVE] as ClientSession | undefined
  return new Proxy(core, {
    get(target, property) {
      if (property === CORE) return target
      if (property === RAW) return db
      if (property === 'collection') {
        return (name: string, options?: Parameters<Db['collection']>[1]) =>
          lazyCollection(db.collection(name, options), active)
      }
      if (property === 'command' || property === 'aggregate') {
        return (first: Document | Document[], options?: Record<string, unknown>) => {
          const session = active()
          const method = db[property] as (...a: unknown[]) => unknown
          return method.call(
            db,
            first,
            session && !options?.session ? { ...options, session } : options,
          )
        }
      }
      return (target as unknown as Record<PropertyKey, unknown>)[property]
    },
  }) as Db
}
