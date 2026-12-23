import type { DatabaseViolation } from 'temenos'

const DUPLICATE_KEY = [11000, 11001, 12582]
const VALIDATION_FAILED = 121

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

/**
 * Maps a MongoDB error to a constraint violation, or `undefined` for anything else. A duplicate key
 * (code 11000) is `unique`, with the fields of the index; a failed collection validator (code 121)
 * is `check`. A document that does not fit its Mongoose schema, or an id that is none, names the
 * paths: `not-null` when only required values are missing, else `check`. Never returns values.
 */
export function mongooseClassifier(error: unknown): DatabaseViolation | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      if (e.name === 'ValidationError' && e.errors && typeof e.errors === 'object') {
        const errors = Object.entries(e.errors as Record<string, { kind?: unknown } | null>)
        const missing = errors.length > 0 && errors.every(([, one]) => one?.kind === 'required')
        const fields = errors.map(([path]) => path)
        return { kind: missing ? 'not-null' : 'check', ...(fields.length > 0 && { fields }) }
      }
      if (e.name === 'CastError') {
        const path = text(e.path)
        return { kind: 'check', ...(path && { fields: [path] }) }
      }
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

/**
 * The `timeout` of the Database contract (ADR-132): `'statement'` for an operation past its
 * `maxTimeMS` (code 50), `'connection'` when the driver waited too long for a pooled connection, or Mongoose for
 * the connection to open.
 */
export function mongooseTimeout(error: unknown): 'statement' | 'connection' | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      if (e.code === 50 || e.codeName === 'MaxTimeMSExpired') return 'statement'
      if (e.name === 'MongoWaitQueueTimeoutError') return 'connection'
      if (e.name === 'MongooseError' && / buffering timed out after /.test(text(e.message) ?? ''))
        return 'connection'
      current = e.cause
    }
    return undefined
  } catch {
    return undefined
  }
}
