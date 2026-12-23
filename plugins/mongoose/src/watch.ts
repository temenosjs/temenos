import { queryStarted } from 'temenos'

/** On a driver class that reports its operations. */
const WATCHED = Symbol.for('temenos.mongodb.watched')

type Loose = Record<PropertyKey, unknown>
type Method = (...args: unknown[]) => unknown

/** Operations that go to the server themselves; the others are built from these or from a cursor. */
const DIRECT = [
  'insertOne',
  'bulkWrite',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'distinct',
  'estimatedDocumentCount',
]

/** The names in a filter or pipeline without its values: `{ memberId: ?, year: { $gt: ? } }`. */
function shape(value: unknown, depth = 0): string {
  if (Array.isArray(value)) {
    const parts = value.slice(0, 10).filter((item) => isPlain(item))
    return parts.length === 0 || depth > 4
      ? '?'
      : `[${parts.map((item) => shape(item, depth + 1)).join(', ')}]`
  }
  if (!isPlain(value) || depth > 4) return '?'
  const fields = Object.entries(value).slice(0, 20)
  if (fields.length === 0) return '{}'
  return `{ ${fields.map(([name, inner]) => `${name}: ${shape(inner, depth + 1)}`).join(', ')} }`
}

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** What a cursor will ask for, noted when `find()` or `aggregate()` made it. */
const asked = new WeakMap<object, string>()

/**
 * Makes the MongoDB driver report its operations to the app (ADR-191), for the slow query log, the
 * N+1 check and `/metrics`. The driver's own command events would decode every answer a second time
 * (half again the CPU for a large one), so its `Collection` and cursor classes are wrapped instead,
 * reached from a collection because each copy of the driver has its own. A cursor counts once, for
 * its first batch.
 *
 * This file is the same in `@temenosjs/mongodb` and `@temenosjs/mongoose`; a test compares them.
 */
export function watchCollections(collection: object): void {
  const proto = Object.getPrototypeOf(collection) as Loose
  if (Object.hasOwn(proto, WATCHED)) return
  proto[WATCHED] = true
  const nameOf = (target: unknown) => (target as { collectionName?: string }).collectionName

  for (const name of DIRECT) {
    const original = proto[name] as Method | undefined
    if (typeof original !== 'function') continue
    proto[name] = async function (this: unknown, ...args: unknown[]) {
      const at = name === 'distinct' ? 1 : 0
      const filter = name === 'insertOne' || name === 'bulkWrite' ? '' : shape(args[at] ?? {})
      const ended = queryStarted(`${nameOf(this)}.${name}(${filter})`)
      try {
        return await original.apply(this, args)
      } finally {
        ended()
      }
    }
  }
  for (const name of ['find', 'aggregate']) {
    const original = proto[name] as Method | undefined
    if (typeof original !== 'function') continue
    proto[name] = function (this: unknown, ...args: unknown[]) {
      const cursor = original.apply(this, args) as object
      asked.set(cursor, `${nameOf(this)}.${name}(${shape(args[0] ?? {})})`)
      watchCursor(Object.getPrototypeOf(cursor) as Loose)
      return cursor
    }
  }
}

function watchCursor(proto: Loose): void {
  const original = proto._initialize as Method | undefined
  if (typeof original !== 'function' || Object.hasOwn(proto, WATCHED)) return
  proto[WATCHED] = true
  proto._initialize = async function (this: object, ...args: unknown[]) {
    const statement = asked.get(this)
    const ended = statement === undefined ? undefined : queryStarted(statement)
    try {
      return await original.apply(this, args)
    } finally {
      ended?.()
    }
  }
}
