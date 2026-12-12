import type { SQL } from 'drizzle-orm'

/** The rows of a raw `execute()` result: mysql2 answers `[rows, fields]`, other drivers the rows. */
export function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) {
    const first = result[0]
    return (Array.isArray(first) ? first : result) as Record<string, unknown>[]
  }
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
}

/** A date as the UTC `DATETIME(3)` text MySQL stores (the columns hold UTC). */
export const utc = (date: Date): string => date.toISOString().slice(0, 23).replace('T', ' ')

export type Executor = { execute(query: SQL): PromiseLike<unknown> }
