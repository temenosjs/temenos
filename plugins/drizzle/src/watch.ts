import { queryStarted } from 'temenos'

/** On a prepared query class that reports its queries. */
const WATCHED = Symbol.for('temenos.drizzle.watched')

type Loose = Record<PropertyKey, unknown>
type Run = () => Promise<unknown>

/**
 * Makes Drizzle report its queries to the app (ADR-191), for the slow query log, the N+1 check and
 * `/metrics`. Every asynchronous driver runs its queries, in and out of transactions, through
 * `queryWithCache(statement, values, run)` of its prepared query class; `run` is the trip to the
 * database, so an answer from Drizzle's own cache is not counted.
 */
export function watchPrepared(prepared: { prototype: object }): void {
  const proto = prepared.prototype as Loose
  const original = proto.queryWithCache as
    | ((statement: string, values: unknown, run: Run) => Promise<unknown>)
    | undefined
  if (typeof original !== 'function' || Object.hasOwn(proto, WATCHED)) return
  proto[WATCHED] = true
  proto.queryWithCache = function (statement: string, values: unknown, run: Run) {
    return original.call(this, statement, values, async () => {
      const ended = queryStarted(statement)
      try {
        return await run()
      } finally {
        ended()
      }
    })
  }
}

/**
 * The same for the synchronous SQLite drivers (`bun:sqlite`, `better-sqlite3`), which run a query in
 * `run`, `all`, `get` or `values` of their prepared query; `all` may call `values`.
 */
export function watchSync(db: unknown): void {
  const { session, resultKind } = db as { session?: Loose; resultKind?: unknown }
  if (resultKind !== 'sync') return
  const prepare = session?.prepareQuery as ((...args: unknown[]) => Loose) | undefined
  if (!session || typeof prepare !== 'function' || Object.hasOwn(session, WATCHED)) return
  session[WATCHED] = true
  session.prepareQuery = function (this: unknown, ...args: unknown[]) {
    const prepared = prepare.apply(this, args)
    const proto = Object.getPrototypeOf(prepared) as Loose
    if (!Object.hasOwn(proto, WATCHED)) watchPreparedSync(proto)
    return prepared
  }
}

function watchPreparedSync(proto: Loose): void {
  proto[WATCHED] = true
  let inside = false
  for (const name of ['run', 'all', 'get', 'values']) {
    const original = proto[name] as ((...args: unknown[]) => unknown) | undefined
    if (typeof original !== 'function') continue
    proto[name] = function (this: { query?: { sql?: unknown } }, ...args: unknown[]) {
      const statement = this.query?.sql
      if (inside || typeof statement !== 'string') return original.apply(this, args)
      inside = true
      const ended = queryStarted(statement)
      try {
        return original.apply(this, args)
      } finally {
        inside = false
        ended()
      }
    }
  }
}
