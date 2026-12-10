import type { DatabaseViolation } from '../plugins/contracts'

/** The response for a constraint violation that no `errors({...})` entry claims (DESIGN §9). */
export interface ViolationResponse {
  status: number
  body: { message: string; code: string; field?: string; details?: { fields: string[] } }
}

/**
 * Maps a violation to `409 DUPLICATE`, `409 REFERENCE_ERROR` or `400 BAD_REQUEST`. Only field names
 * are sent, never the values (a database message such as `Key (email)=(ann@…)` holds user data),
 * and never constraint or table names.
 */
export function violationResponse(violation: DatabaseViolation): ViolationResponse {
  const fields = [...(violation.fields ?? [])]
  const one = fields.length === 1 ? fields[0] : undefined
  const where = one ? { field: one } : fields.length > 1 ? { details: { fields } } : {}
  switch (violation.kind) {
    case 'unique':
      return {
        status: 409,
        body: {
          message: one
            ? `A record with this ${one} already exists`
            : fields.length > 1
              ? `A record with this ${fields.join(' and ')} already exists`
              : 'This record already exists',
          code: 'DUPLICATE',
          ...where,
        },
      }
    case 'foreign-key':
      return violation.referenced
        ? {
            status: 409,
            body: {
              message: 'This record is still used by other records',
              code: 'REFERENCE_ERROR',
            },
          }
        : {
            status: 409,
            body: {
              message: one
                ? `${one} refers to a record that does not exist`
                : 'A referenced record does not exist',
              code: 'REFERENCE_ERROR',
              ...where,
            },
          }
    case 'not-null':
      return {
        status: 400,
        body: {
          message: one ? `${one} is required` : 'A required value is missing',
          code: 'BAD_REQUEST',
          ...where,
        },
      }
    case 'check':
      return {
        status: 400,
        body: { message: 'A value is not allowed', code: 'BAD_REQUEST', ...where },
      }
  }
}
