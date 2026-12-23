import { getTableColumns, getTableName, is, Table } from 'drizzle-orm'
import type { DatabaseViolation } from 'temenos'
import { connectionTimedOut } from './pool'

/** Postgres SQLSTATE codes of the integrity violations Temenos JS maps (class 23). */
const KINDS: Record<string, DatabaseViolation['kind']> = {
  '23505': 'unique',
  '23503': 'foreign-key',
  '23502': 'not-null',
  '23514': 'check',
}

interface PgError {
  sqlstate: string
  constraint?: string | undefined
  table?: string | undefined
  column?: string | undefined
  detail?: string | undefined
}

const field = (value: unknown) => (typeof value === 'string' ? value : undefined)

/**
 * The Postgres error inside `error`: Drizzle wraps the driver's error in `cause`. Bun's SQL client
 * puts the SQLSTATE in `errno`, node-postgres and postgres.js in `code`.
 */
function findPgError(error: unknown): PgError | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as Record<string, unknown>
    const sqlstate = [candidate.errno, candidate.code].find(
      (value): value is string => typeof value === 'string' && /^[0-9A-Z]{5}$/.test(value),
    )
    if (sqlstate) {
      return {
        sqlstate,
        constraint: field(candidate.constraint) ?? field(candidate.constraint_name),
        table: field(candidate.table) ?? field(candidate.table_name),
        column: field(candidate.column) ?? field(candidate.column_name),
        detail: field(candidate.detail),
      }
    }
    current = candidate.cause
  }
  return undefined
}

/** `Key (member_id, "bookId")=(…) …` → `['member_id', 'bookId']`. The values are dropped. */
function keyColumns(detail: string | undefined): string[] {
  const match = detail?.match(/^Key \((.+?)\)=/)
  if (!match?.[1]) return []
  return match[1].split(/,\s*/).map((column) => column.replace(/^"(.*)"$/, '$1'))
}

/** Table name → (column name → property name), from the schema given to `drizzle({ schema })`. */
function columnKeys(fullSchema: Record<string, unknown> | undefined) {
  const byTable = new Map<string, Map<string, string>>()
  for (const value of Object.values(fullSchema ?? {})) {
    if (!is(value, Table)) continue
    const keys = new Map<string, string>()
    for (const [key, column] of Object.entries(getTableColumns(value))) keys.set(column.name, key)
    byTable.set(getTableName(value), keys)
  }
  return byTable
}

/**
 * Builds the `classify` of the Database contract for Postgres. Column names are reported as the
 * property names of your Drizzle schema when you passed `schema` to `drizzle(...)`.
 */
export function postgresClassifier(
  fullSchema: () => Record<string, unknown> | undefined,
): (error: unknown) => DatabaseViolation | undefined {
  let keys: Map<string, Map<string, string>> | undefined
  return (error) => {
    const pg = findPgError(error)
    const kind = pg && KINDS[pg.sqlstate]
    if (!pg || !kind) return undefined
    keys ??= columnKeys(fullSchema())
    const referenced = kind === 'foreign-key' && /is still referenced/.test(pg.detail ?? '')
    const columns = kind === 'not-null' ? (pg.column ? [pg.column] : []) : keyColumns(pg.detail)
    const names = keys.get(pg.table ?? '')
    const fields = columns.map((column) => names?.get(column) ?? column)
    return {
      kind,
      ...(pg.constraint !== undefined && { constraint: pg.constraint }),
      ...(fields.length > 0 && { fields }),
      ...(referenced && { referenced }),
    }
  }
}

/**
 * Postgres SQLSTATEs of a statement the server stopped for running too long: `statement_timeout`
 * (57014, query_canceled) and `lock_timeout` (55P03, lock_not_available).
 */
const TIMEOUTS = new Set(['57014', '55P03'])

/** Builds the `timeout` of the Database contract for Postgres (ADR-132). */
export function postgresTimeout(error: unknown): 'statement' | 'connection' | undefined {
  const pg = findPgError(error)
  if (pg && TIMEOUTS.has(pg.sqlstate)) return 'statement'
  return connectionTimedOut(error) ? 'connection' : undefined
}
