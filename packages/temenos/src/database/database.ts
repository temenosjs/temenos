import {
  getContext,
  hasWritten,
  markWrite,
  type RequestContext,
  rootContext,
  withContextOverride,
} from '../context'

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

/**
 * Where a map of open transactions keeps the object its nested transactions queue on. Each open
 * transaction gets one of its own, because the handle cannot tell the levels apart: a provider with no
 * nested transactions of its own (Prisma, Kysely, MongoDB) hands the outer one's handle to the inner,
 * and a transaction that waited for its own turn to end would wait forever.
 */
export const TURN: object = {}

/** What the transactions opened inside the current one queue on. `outer` is its handle. */
export function turnOf(outer: object): object {
  const open = getContext()?.tx as OpenTransactions | null | undefined
  return (open?.get(TURN) as object | undefined) ?? outer
}

/** Runs `fn` with `handle` as the transaction of `client` (requires a request or job context). */
export function withTransaction<T>(
  client: object,
  handle: unknown,
  fn: () => T,
  /** The lists an outermost `transaction()` collects events and commit work in. */
  scope?: Pick<RequestContext, 'outbox' | 'commit'>,
): T {
  const outer = getContext()?.tx as OpenTransactions | null | undefined
  const next = new Map(outer)
  next.set(client, handle)
  next.set(TURN, {})
  return withContextOverride(scope ? { tx: next, ...scope } : { tx: next }, fn)
}

/**
 * Reading this symbol off a `database()` wrapper answers the open transaction handle of the current
 * request (or `undefined`). It is for database plugins whose client cannot be swapped for a
 * transaction (MongoDB: the session goes into every call), not part of the public API.
 */
const ACTIVE_TRANSACTION = Symbol.for('temenos.activeTransaction')

/**
 * Reading this one answers an object that stands for the current request or job (or `undefined`): the
 * same one all through it, also inside transactions. It is for database plugins that keep something per
 * request (MikroORM: the entities it has loaded), not part of the public API.
 */
const REQUEST_SCOPE = Symbol.for('temenos.requestScope')

/** Options of `database()`. */
export interface DatabaseOptions<Client extends object> {
  /**
   * A second client, connected to a read replica. Outside `transaction()`, queries that only read
   * (`select`, `selectDistinct`, `$count`, `query`, `selectFrom`) use it, until the request has
   * written; everything else uses the primary.
   */
  replica?: Client
}

/** Top-level members of a client that only read, so they can be served by a replica. */
const READS = new Set<PropertyKey>([
  'select',
  'selectDistinct',
  'selectDistinctOn',
  '$count',
  'query',
  'selectFrom',
])

/**
 * Wraps your database client (for example a Drizzle instance) so it uses the open transaction
 * automatically. Outside `transaction()` it behaves exactly like the client you passed.
 *
 * The result has the same type as the client, so queries, relations and `db.transaction` keep
 * working. To nest, call `transaction()` again (a savepoint): `db` inside follows it, while inside
 * Drizzle's own `db.transaction(async (tx) => ...)` only `tx` is in the savepoint.
 *
 * With `{ replica }`, reads that run outside `transaction()` use the replica until the request has written
 * anything, then the primary, so a handler always sees its own writes. Without a request or job run (a script)
 * nothing is tracked, so everything uses the primary.
 *
 * @example
 * export const db = database(drizzle({ client: new SQL(env.DATABASE_URL), schema }))
 *
 * await transaction(async () => {
 *   await db.insert(loans).values(...) // runs inside the transaction
 * })
 */
export function database<const Client extends object>(
  client: Client,
  options: DatabaseOptions<Client> = {},
): Client {
  if (wrapped.has(client)) return client
  const { replica } = options
  const proxy = new Proxy(client, {
    get(target, property) {
      const open = activeTransaction(target)
      if (property === ACTIVE_TRANSACTION) return open
      if (property === REQUEST_SCOPE) {
        const context = getContext()
        return context && rootContext(context)
      }
      const isRead = READS.has(property)
      const source = (open ??
        (replica && isRead && getContext() && !hasWritten() ? replica : target)) as Record<
        PropertyKey,
        unknown
      >
      const value = source[property]
      // anything else that can be called may write (insert, update, delete, execute...): from here on
      // this request reads the primary, so it sees its own writes
      if (replica && !isRead && typeof value === 'function') markWrite()
      return typeof value === 'function' ? value.bind(source) : value
    },
    has(target, property) {
      return property in ((activeTransaction(target) ?? target) as object)
    },
  })
  wrapped.set(proxy, client)
  return proxy
}
