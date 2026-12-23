import type { DatabaseViolation } from 'temenos'

/** Postgres SQLSTATE codes of the integrity violations Temenos JS maps (class 23). */
const KINDS: Record<string, DatabaseViolation['kind']> = {
  '23505': 'unique',
  '23503': 'foreign-key',
  '23502': 'not-null',
  '23514': 'check',
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** `Key (member_id, "bookId")=(…) …` → `['member_id', 'bookId']`. The values are dropped. */
function keyColumns(detail: string | undefined): string[] {
  const match = detail?.match(/^Key \((.+?)\)=/)
  if (!match?.[1]) return []
  return match[1].split(/,\s*/).map((column) => column.replace(/^"(.*)"$/, '$1'))
}

/**
 * Maps a Postgres error that Kysely passed through (`pg` puts the SQLSTATE in `code`) to a
 * constraint violation, or `undefined` for anything else. Fields are column names; never values.
 */
export function kyselyClassifier(error: unknown): DatabaseViolation | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      const code = [e.code, e.errno].find(
        (v): v is string => typeof v === 'string' && /^[0-9A-Z]{5}$/.test(v),
      )
      const kind = code ? KINDS[code] : undefined
      if (kind) {
        const detail = text(e.detail)
        const constraint = text(e.constraint)
        const column = text(e.column)
        const fields = kind === 'not-null' ? (column ? [column] : []) : keyColumns(detail)
        const referenced = kind === 'foreign-key' && /is still referenced/.test(detail ?? '')
        return {
          kind,
          ...(constraint !== undefined && { constraint }),
          ...(fields.length > 0 && { fields }),
          ...(referenced && { referenced }),
        }
      }
      current = e.cause
    }
    return undefined
  } catch {
    return undefined
  }
}

/** Postgres SQLSTATEs of a statement stopped for running too long: statement_timeout, lock_timeout. */
const TIMEOUTS = new Set(['57014', '55P03'])

/**
 * The `timeout` of the Database contract (ADR-132): `'statement'` for a statement the server
 * stopped, `'connection'` when node-postgres gave up waiting for a free connection.
 */
export function kyselyTimeout(error: unknown): 'statement' | 'connection' | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      const code = [e.code, e.errno].find((v): v is string => typeof v === 'string')
      if (code && TIMEOUTS.has(code)) return 'statement'
      if (
        typeof e.message === 'string' &&
        /timeout exceeded when trying to connect/.test(e.message)
      )
        return 'connection'
      current = e.cause
    }
    return undefined
  } catch {
    return undefined
  }
}
