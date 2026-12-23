import { getTableColumns, getTableName, is, type Table } from 'drizzle-orm'
import { getTableConfig, MySqlTable } from 'drizzle-orm/mysql-core'
import type { DatabaseViolation } from 'temenos'

/** MySQL and MariaDB error numbers of the integrity violations Temenos JS maps. */
const KINDS: Record<number, DatabaseViolation['kind']> = {
  1062: 'unique', // ER_DUP_ENTRY
  1586: 'unique', // ER_DUP_ENTRY_WITH_KEY_NAME
  1452: 'foreign-key', // ER_NO_REFERENCED_ROW_2: a child row points at nothing
  1451: 'foreign-key', // ER_ROW_IS_REFERENCED_2: a parent row is still referenced
  1048: 'not-null', // ER_BAD_NULL_ERROR
  1364: 'not-null', // ER_NO_DEFAULT_FOR_FIELD
  3819: 'check', // ER_CHECK_CONSTRAINT_VIOLATED (MySQL)
  4025: 'check', // ER_CONSTRAINT_FAILED (MariaDB)
}

interface MySqlError {
  errno: number
  message: string
}

/** The MySQL error inside `error`: Drizzle wraps the driver's error in `cause`. */
function findMySqlError(error: unknown): MySqlError | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as Record<string, unknown>
    if (typeof candidate.errno === 'number' && KINDS[candidate.errno]) {
      const message = candidate.sqlMessage ?? candidate.message
      return { errno: candidate.errno, message: typeof message === 'string' ? message : '' }
    }
    current = candidate.cause
  }
  return undefined
}

const tablesOf = (fullSchema: Record<string, unknown> | undefined): MySqlTable[] =>
  Object.values(fullSchema ?? {}).filter((value): value is MySqlTable => is(value, MySqlTable))

/** `(`a`, `b`)` → `['a', 'b']`. */
const names = (list: string | undefined) =>
  list ? [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string) : []

const propertyKeys = (table: Table | undefined, columns: string[]) => {
  const keys = new Map<string, string>()
  if (table) {
    for (const [key, column] of Object.entries(getTableColumns(table))) keys.set(column.name, key)
  }
  return columns.map((column) => keys.get(column) ?? column)
}

/** The columns of the unique index called `index` (column names), looked up in the schema. */
function uniqueColumns(tables: MySqlTable[], index: string, table?: string): string[] {
  for (const candidate of tables) {
    if (table && getTableName(candidate) !== table) continue
    const config = getTableConfig(candidate)
    const named = (columns: { name?: string }[]) => columns.map((c) => c.name as string)
    if (index === 'PRIMARY') {
      const key = config.primaryKeys[0]
      if (key) return named(key.columns)
      const single = config.columns.filter((c) => c.primary)
      if (single.length > 0) return named(single)
    }
    for (const unique of config.uniqueConstraints) {
      if (unique.name === index) return named(unique.columns)
    }
    for (const found of config.indexes) {
      if (found.config.unique && found.config.name === index) {
        return named(found.config.columns.filter((c) => 'name' in c) as { name?: string }[])
      }
    }
    // `.unique()` on one column names the index after the column, or after the name you gave it
    for (const column of config.columns) {
      if (column.isUnique && (column.uniqueName ?? column.name) === index) return [column.name]
    }
  }
  return []
}

/**
 * Builds the `classify` of the Database contract for MySQL and MariaDB. Column names are reported
 * as the property names of your Drizzle schema when you passed `schema` to `drizzle(...)`.
 */
export function mysqlClassifier(
  fullSchema: () => Record<string, unknown> | undefined,
): (error: unknown) => DatabaseViolation | undefined {
  return (error) => {
    const found = findMySqlError(error)
    const kind = found && KINDS[found.errno]
    if (!found || !kind) return undefined
    const tables = tablesOf(fullSchema())
    const byName = (name: string | undefined) =>
      tables.find((candidate) => getTableName(candidate) === name)
    const message = found.message
    let constraint: string | undefined
    let fields: string[] = []
    let referenced = false

    if (kind === 'unique') {
      // MySQL 8: for key 'table.index'; MariaDB and older MySQL: for key 'index'
      const key = message.match(/for key '([^']+)'/)?.[1]
      const [table, index] = key?.includes('.')
        ? (key.split('.', 2) as [string, string])
        : [undefined, key]
      constraint = index
      if (index) fields = propertyKeys(byName(table), uniqueColumns(tables, index, table))
    } else if (kind === 'foreign-key') {
      constraint = message.match(/CONSTRAINT `([^`]+)`/)?.[1]
      referenced = found.errno === 1451
      const own = names(message.match(/FOREIGN KEY \(([^)]*)\)/)?.[1])
      const target = names(message.match(/REFERENCES `[^`]+` \(([^)]*)\)/)?.[1])
      const owner = message.match(/\(`[^`]+`\.`([^`]+)`,/)?.[1]
      const referencedTable = message.match(/REFERENCES `([^`]+)`/)?.[1]
      fields = referenced
        ? propertyKeys(byName(referencedTable), target)
        : propertyKeys(byName(owner), own)
    } else if (kind === 'not-null') {
      const column = message.match(/Column '([^']+)'/)?.[1] ?? message.match(/Field '([^']+)'/)?.[1]
      if (column) {
        const owner = tables.find((candidate) =>
          Object.values(getTableColumns(candidate)).some((c) => c.name === column),
        )
        fields = propertyKeys(owner, [column])
      }
    } else {
      constraint = message.match(/constraint '?`?([^'`]+)'?`? is violated/i)?.[1]
    }
    return {
      kind,
      ...(constraint !== undefined && { constraint }),
      ...(fields.length > 0 && { fields }),
      ...(referenced && { referenced }),
    }
  }
}

/**
 * MySQL and MariaDB error numbers of a statement stopped for running too long: MySQL's
 * `max_execution_time` (3024), MariaDB's `max_statement_time` (1969) and a lock wait (1205).
 */
const TIMEOUTS = new Set([3024, 1969, 1205])

/** Builds the `timeout` of the Database contract for MySQL (ADR-132). */
export function mysqlTimeout(error: unknown): 'statement' | 'connection' | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as Record<string, unknown>
    if (typeof candidate.errno === 'number' && TIMEOUTS.has(candidate.errno)) return 'statement'
    current = candidate.cause
  }
  return undefined
}
