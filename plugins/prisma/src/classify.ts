import type { DatabaseViolation } from 'temenos'

interface DriverCause {
  originalCode?: unknown
  code?: unknown
  kind?: unknown
  originalMessage?: unknown
  message?: unknown
  constraint?: { index?: unknown; fields?: unknown }
}

const asCause = (error: unknown): { code: string; cause: DriverCause } | undefined => {
  if (typeof error !== 'object' || error === null) return undefined
  const { code, meta } = error as {
    code?: unknown
    meta?: { driverAdapterError?: { cause?: unknown } }
  }
  if (typeof code !== 'string' || !/^P\d{4}$/.test(code)) return undefined
  return { code, cause: (meta?.driverAdapterError?.cause ?? {}) as DriverCause }
}

/** What Prisma 8 throws for a failed statement (`SqlQueryError`): the database's own answer. */
interface QueryError {
  sqlState: string
  constraint?: unknown
  column?: unknown
  detail?: unknown
  message?: unknown
}

const asQueryError = (error: unknown): QueryError | undefined => {
  if (typeof error !== 'object' || error === null) return undefined
  const { kind, sqlState } = error as { kind?: unknown; sqlState?: unknown }
  return kind === 'sql_query' && typeof sqlState === 'string' ? (error as QueryError) : undefined
}

const KINDS: Record<string, DatabaseViolation['kind']> = {
  '23505': 'unique',
  '23503': 'foreign-key',
  '23502': 'not-null',
  '23514': 'check',
}

/** `Key (member_id, "bookId")=(…) …` → `['member_id', 'bookId']`. The values are dropped. */
const keyColumns = (detail: string): string[] =>
  /^Key \((.+?)\)=/
    .exec(detail)?.[1]
    ?.split(/,\s*/)
    .map((column) => column.replace(/^"(.*)"$/, '$1')) ?? []

function violationOf(error: QueryError): DatabaseViolation | undefined {
  const kind = KINDS[error.sqlState]
  if (!kind) return undefined
  const detail = String(error.detail ?? '')
  const column =
    typeof error.column === 'string'
      ? error.column
      : /^null value in column "([^"]+)"/.exec(String(error.message ?? ''))?.[1]
  const fields = kind === 'not-null' ? (column ? [column] : []) : keyColumns(detail)
  return {
    kind,
    ...(typeof error.constraint === 'string' ? { constraint: error.constraint } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(kind === 'foreign-key' && /is still referenced/.test(detail) ? { referenced: true } : {}),
  }
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((v) => typeof v === 'string') && value.length > 0
    ? (value as string[])
    : undefined

/**
 * Maps a Prisma error to a constraint violation, or `undefined` when it is anything else. Works from
 * the database's own code on Prisma 8. On Prisma 7 from Prisma's error codes (`P2002` unique, `P2003` foreign key, `P2011` null) and, for raw queries
 * (`P2010`) and check constraints, from the database's own code under it. Never reads the row's
 * values: only the constraint's name.
 */
export function prismaClassifier(error: unknown): DatabaseViolation | undefined {
  try {
    const failed = asQueryError(error)
    if (failed) return violationOf(failed)
    const found = asCause(error)
    if (!found) return undefined
    const { cause } = found
    const sqlState = String(cause.originalCode ?? cause.code ?? '')
    const kind = String(cause.kind ?? '')
    const index = cause.constraint?.index
    const named = /constraint "([^"]+)"/.exec(
      String(cause.originalMessage ?? cause.message ?? ''),
    )?.[1]
    const constraint = typeof index === 'string' ? index : named
    const fields = strings(cause.constraint?.fields)
    const base = { ...(constraint ? { constraint } : {}), ...(fields ? { fields } : {}) }

    const unique =
      found.code === 'P2002' ||
      sqlState === '23505' ||
      sqlState === '1062' ||
      kind === 'UniqueConstraintViolation'
    if (unique) return { kind: 'unique', ...base }

    const foreign =
      found.code === 'P2003' ||
      sqlState === '23503' ||
      sqlState === '1452' ||
      sqlState === '1451' ||
      kind === 'ForeignKeyConstraintViolation'
    if (foreign) {
      const message = String(cause.originalMessage ?? '')
      // a row others still point to was deleted or changed (Postgres "update or delete", MySQL "parent row")
      const referenced = /^update or delete on table|cannot delete or update a parent row/i.test(
        message,
      )
      return { kind: 'foreign-key', ...base, ...(referenced ? { referenced: true } : {}) }
    }

    if (
      found.code === 'P2011' ||
      sqlState === '23502' ||
      sqlState === '1048' ||
      kind === 'NullConstraintViolation'
    ) {
      return { kind: 'not-null', ...(fields ? { fields } : {}) }
    }
    if (found.code === 'P2004' || sqlState === '23514' || sqlState === '3819') {
      return { kind: 'check', ...base }
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * The `timeout` of the Database contract (ADR-132): `'connection'` for Prisma 7's P2024 and
 * node-postgres' own message on Prisma 8 (no connection came free in time), `'statement'` when Postgres stopped a statement
 * (statement_timeout 57014, lock_timeout 55P03) or MySQL did (3024, 1969, 1205).
 */
export function prismaTimeout(error: unknown): 'statement' | 'connection' | undefined {
  try {
    const failed = asQueryError(error)
    if (failed) return ['57014', '55P03'].includes(failed.sqlState) ? 'statement' : undefined
    if (waitedForConnection(error)) return 'connection'
    const found = asCause(error)
    if (!found) return undefined
    if (found.code === 'P2024') return 'connection'
    const code = String(found.cause.originalCode ?? found.cause.code ?? '')
    return ['57014', '55P03', '3024', '1969', '1205'].includes(code) ? 'statement' : undefined
  } catch {
    return undefined
  }
}

/** node-postgres gave up waiting for the pool; Prisma 8 passes the error on, or wraps it. */
function waitedForConnection(error: unknown): boolean {
  let current = error
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (/timeout exceeded when trying to connect/.test(current.message)) return true
    current = current.cause
  }
  return false
}
