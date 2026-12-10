import { getContext, withContextOverride } from '../context'

/**
 * Transactions that are open in the current request or job, by the database they belong to.
 * `transaction()` fills it; `database()` reads it.
 */
export type OpenTransactions = ReadonlyMap<object, unknown>

/** Wrapper → the client it wraps. Open transactions are keyed by the client, never the wrapper. */
const wrapped = new WeakMap<object, object>()

/** The client behind a `database()` wrapper, or `client` itself when it is not wrapped. */
export function rawClient(client: object): object {
  return wrapped.get(client) ?? client
}

/** The transaction handle for `client` in the current request or job, if one is open. */
export function activeTransaction(client: object): unknown {
  const open = getContext()?.tx as OpenTransactions | null | undefined
  return open?.get(client)
}

/** Runs `fn` with `handle` as the transaction of `client` (requires a request or job context). */
export function withTransaction<T>(client: object, handle: unknown, fn: () => T): T {
  const outer = getContext()?.tx as OpenTransactions | null | undefined
  const next = new Map(outer ?? [])
  next.set(client, handle)
  return withContextOverride({ tx: next }, fn)
}

/**
 * Wraps your database client (for example a Drizzle instance) so it uses the open transaction
 * automatically. Outside `transaction()` it behaves exactly like the client you passed.
 *
 * The result has the same type as the client, so queries, relations and `db.transaction` keep
 * working. To nest, call `transaction()` again (a savepoint): `db` inside follows it, while inside
 * Drizzle's own `db.transaction(async (tx) => ...)` only `tx` is in the savepoint.
 *
 * @example
 * export const db = database(drizzle({ client: new SQL(env.DATABASE_URL), schema }))
 *
 * await transaction(async () => {
 *   await db.insert(loans).values(...) // runs inside the transaction
 * })
 */
export function database<const Client extends object>(client: Client): Client {
  if (wrapped.has(client)) return client
  const proxy = new Proxy(client, {
    get(target, property) {
      const source = (activeTransaction(target) ?? target) as Record<PropertyKey, unknown>
      const value = source[property]
      return typeof value === 'function' ? value.bind(source) : value
    },
    has(target, property) {
      return property in ((activeTransaction(target) ?? target) as object)
    },
  })
  wrapped.set(proxy, client)
  return proxy
}
