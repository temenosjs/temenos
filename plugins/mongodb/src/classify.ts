import type { DatabaseViolation } from 'temenos'

const DUPLICATE_KEY = [11000, 11001, 12582]
const VALIDATION_FAILED = 121

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

/**
 * Maps a MongoDB error to a constraint violation, or `undefined` for anything else. A duplicate key
 * (code 11000) is `unique`, with the fields of the index; a failed collection validator (code 121)
 * is `check`. MongoDB has no foreign keys and no not-null constraints. Never returns values.
 */
export function mongoClassifier(error: unknown): DatabaseViolation | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      const code = typeof e.code === 'number' ? e.code : undefined
      if (code !== undefined && DUPLICATE_KEY.includes(code)) {
        const pattern = (e.keyPattern ??
          (e.errorResponse as Record<string, unknown> | undefined)?.keyPattern) as
          | Record<string, unknown>
          | undefined
        const fields = pattern && typeof pattern === 'object' ? Object.keys(pattern) : []
        // `E11000 duplicate key error collection: app.members index: email_1 dup key: { … }`
        const constraint = text(e.message)?.match(/ index: (\S+)/)?.[1]
        return {
          kind: 'unique',
          ...(constraint !== undefined && { constraint }),
          ...(fields.length > 0 && { fields }),
        }
      }
      if (code === VALIDATION_FAILED) return { kind: 'check' }
      current = e.cause
    }
    return undefined
  } catch {
    return undefined
  }
}
