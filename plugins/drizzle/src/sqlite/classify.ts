import { getTableColumns, getTableName, is, type Table } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { DatabaseViolation } from 'temenos'

/** SQLite's extended result codes of the constraint violations Temenos JS maps. */
const KINDS: Record<number, DatabaseViolation['kind']> = {
  2067: 'unique', // SQLITE_CONSTRAINT_UNIQUE
  1555: 'unique', // SQLITE_CONSTRAINT_PRIMARYKEY
  787: 'foreign-key', // SQLITE_CONSTRAINT_FOREIGNKEY
  1299: 'not-null', // SQLITE_CONSTRAINT_NOTNULL
  275: 'check', // SQLITE_CONSTRAINT_CHECK
}

/** The SQLite error inside `error`: Drizzle wraps the driver's error in `cause`. */
function findSqliteError(error: unknown): { code: number; message: string } | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as Record<string, unknown>
    // bun:sqlite puts the extended code in `errno`, libsql in `rawCode`
    const code = [candidate.errno, candidate.rawCode].find(
      (value): value is number => typeof value === 'number' && KINDS[value] !== undefined,
    )
    if (code !== undefined) {
      return { code, message: typeof candidate.message === 'string' ? candidate.message : '' }
    }
    current = candidate.cause
  }
  return undefined
}

/** `UNIQUE constraint failed: loans.member_id, loans.book_id` → table and columns. */
function failedColumns(message: string): { table?: string; columns: string[] } {
  const list = message.match(/constraint failed: (.+)$/)?.[1]
  if (!list) return { columns: [] }
  const parts = list.split(/,\s*/).map((part) => part.split('.'))
  const table = parts[0]?.length === 2 ? parts[0][0] : undefined
  return {
    ...(table !== undefined && { table }),
    columns: parts.map((part) => part.at(-1) as string),
  }
}

const tablesOf = (fullSchema: Record<string, unknown> | undefined): Table[] =>
  Object.values(fullSchema ?? {}).filter((value): value is SQLiteTable => is(value, SQLiteTable))

/**
 * Builds the `classify` of the Database contract for SQLite (`bun:sqlite` and libsql). Column
 * names are reported as the property names of your Drizzle schema when you passed `schema` to
 * `drizzle(...)`. SQLite does not say which column a foreign key failed on, so that one has no
 * `fields`, and it cannot tell a missing parent from a parent still in use.
 */
export function sqliteClassifier(
  fullSchema: () => Record<string, unknown> | undefined,
): (error: unknown) => DatabaseViolation | undefined {
  return (error) => {
    const found = findSqliteError(error)
    const kind = found && KINDS[found.code]
    if (!found || !kind) return undefined
    if (kind === 'foreign-key') return { kind }
    if (kind === 'check') {
      const constraint = found.message.match(/CHECK constraint failed: (\S+)/)?.[1]
      return { kind, ...(constraint !== undefined && { constraint }) }
    }
    const { table, columns } = failedColumns(found.message)
    const owner = tablesOf(fullSchema()).find((candidate) => getTableName(candidate) === table)
    const keys = new Map<string, string>()
    if (owner)
      for (const [key, column] of Object.entries(getTableColumns(owner))) keys.set(column.name, key)
    const fields = columns.map((column) => keys.get(column) ?? column)
    return { kind, ...(fields.length > 0 && { fields }) }
  }
}
