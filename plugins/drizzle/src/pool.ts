import type { DatabasePool } from 'temenos'

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/** A list-like value's size: an array, or a queue with `length` (mysql2 keeps Denque queues). */
const sizeOf = (value: unknown): number | undefined =>
  value && typeof value === 'object' ? count((value as { length?: unknown }).length) : undefined

/**
 * The figures of the pool behind a Drizzle client (ADR-132), read from the driver's own counters, so
 * nothing touches the database:
 * - node-postgres and Neon `Pool`: open, idle, waiting and max;
 * - mysql2 pool: open, idle, waiting and the connection limit;
 * - Bun's `SQL` and postgres.js: only max (they do not count their connections).
 * `undefined` for anything else.
 */
export function readPool(client: unknown): DatabasePool | undefined {
  // Bun's SQL client is a function (a tagged template) with properties
  if (!client || (typeof client !== 'object' && typeof client !== 'function')) return undefined
  const c = client as Record<string, unknown>
  // node-postgres (and Neon's Pool, which is one)
  if (count(c.totalCount) !== undefined && count(c.idleCount) !== undefined) {
    const max = count((c.options as { max?: unknown } | undefined)?.max)
    return {
      open: count(c.totalCount) as number,
      idle: count(c.idleCount) as number,
      ...(count(c.waitingCount) !== undefined && { waiting: count(c.waitingCount) as number }),
      ...(max !== undefined && { max }),
    }
  }
  // mysql2: the promise pool wraps the callback pool, which keeps the queues
  const inner = (c.pool && typeof c.pool === 'object' ? c.pool : c) as Record<string, unknown>
  const all = sizeOf(inner._allConnections)
  if (all !== undefined) {
    const limit = count(
      (inner.config as { connectionLimit?: unknown } | undefined)?.connectionLimit,
    )
    const idle = sizeOf(inner._freeConnections)
    const waiting = sizeOf(inner._connectionQueue)
    return {
      open: all,
      ...(idle !== undefined && { idle }),
      ...(waiting !== undefined && { waiting }),
      ...(limit !== undefined && limit > 0 && { max: limit }),
    }
  }
  // Bun's SQL and postgres.js keep their options, not their connections
  const max = count((c.options as { max?: unknown } | undefined)?.max)
  return max === undefined ? undefined : { max }
}

/**
 * The driver's client behind a Drizzle instance: `$client`, unless that is a function. A
 * `database()` wrapper hands functions out bound, and Bun's SQL client is one (a tagged template),
 * so it is read through Drizzle's session instead, where its properties are kept.
 */
export function driverClient(db: unknown): unknown {
  const d = db as {
    _?: { session?: { client?: unknown } }
    session?: { client?: unknown }
    $client?: unknown
  }
  const found =
    d.$client && typeof d.$client === 'object'
      ? d.$client
      : (d._?.session?.client ?? d.session?.client ?? d.$client)
  // drizzle-orm/mysql2 given `{ client, mode }` keeps that object as its `$client`
  const inner = (found as { client?: unknown } | undefined)?.client
  return inner && typeof inner === 'object' && !('totalCount' in (found as object)) ? inner : found
}

/** Messages of a driver that gave up waiting for a free connection (node-postgres, Bun's SQL). */
const CONNECTION_TIMEOUT = /timeout exceeded when trying to connect|ERR_POSTGRES_CONNECTION_TIMEOUT/

/** Whether `error` (or one it wraps) says no connection came free in time. */
export function connectionTimedOut(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as { code?: unknown; message?: unknown; cause?: unknown }
    if (typeof candidate.code === 'string' && CONNECTION_TIMEOUT.test(candidate.code)) return true
    if (typeof candidate.message === 'string' && CONNECTION_TIMEOUT.test(candidate.message))
      return true
    current = candidate.cause
  }
  return false
}
