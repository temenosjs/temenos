import type { SQL } from 'drizzle-orm'

/** What a raw statement needs from a Drizzle SQLite client or transaction (any driver, sync or not). */
export interface Executor {
  run(query: SQL): unknown
  all(query: SQL): unknown
}

/** Times are stored as whole milliseconds since the epoch, so they never depend on a time zone. */
export const NOW_MS = "cast(unixepoch('subsec') * 1000 as integer)"

export const rowsOf = (result: unknown): Record<string, unknown>[] =>
  Array.isArray(result) ? (result as Record<string, unknown>[]) : []
