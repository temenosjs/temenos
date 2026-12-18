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

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((v) => typeof v === 'string') && value.length > 0
    ? (value as string[])
    : undefined

/**
 * Maps a Prisma error to a constraint violation, or `undefined` when it is anything else. Works from
 * Prisma's error codes (`P2002` unique, `P2003` foreign key, `P2011` null) and, for raw queries
 * (`P2010`) and check constraints, from the database's own code under it. Never reads the row's
 * values: only the constraint's name.
 */
export function prismaClassifier(error: unknown): DatabaseViolation | undefined {
  try {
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
 * The `timeout` of the Database contract (ADR-132): `'connection'` for Prisma's P2024 (no
 * connection came free in time), `'statement'` when Postgres stopped a statement
 * (statement_timeout 57014, lock_timeout 55P03) or MySQL did (3024, 1969, 1205).
 */
export function prismaTimeout(error: unknown): 'statement' | 'connection' | undefined {
  try {
    const found = asCause(error)
    if (!found) return undefined
    if (found.code === 'P2024') return 'connection'
    const code = String(found.cause.originalCode ?? found.cause.code ?? '')
    return ['57014', '55P03', '3024', '1969', '1205'].includes(code) ? 'statement' : undefined
  } catch {
    return undefined
  }
}
