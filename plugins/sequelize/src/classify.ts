import type { DatabaseViolation } from 'temenos'
import { postgresClassifier, postgresTimeout } from './postgres'

type Loose = Record<string, unknown>

/**
 * `postgresClassifier`, and the checks of the model (`allowNull`, `validate`), which stop the write
 * before the database sees it. Fields are the model's; never values.
 */
export function sequelizeClassifier(error: unknown): DatabaseViolation | undefined {
  const found = postgresClassifier(error)
  if (found) return found
  try {
    const items = validationItems(error as Loose | undefined)
    if (items.length === 0) return undefined
    const missing = items.every((item) => item.type === 'notNull Violation')
    const fields = [
      ...new Set(items.map((i) => i.path).filter((p): p is string => typeof p === 'string')),
    ]
    return { kind: missing ? 'not-null' : 'check', ...(fields.length > 0 && { fields }) }
  } catch {
    return undefined
  }
}

/** The failed checks of a `ValidationError`, or of each row's in `bulkCreate(rows, { validate: true })`. */
function validationItems(error: Loose | undefined): Loose[] {
  if (!error || typeof error !== 'object') return []
  const inner = error.errors
  if (error.name === 'SequelizeValidationError') return Array.isArray(inner) ? inner : []
  if (error.name === 'AggregateError' && Array.isArray(inner)) return inner.flatMap(validationItems)
  if (error.name === 'SequelizeBulkRecordError') return validationItems(inner as Loose)
  return []
}

/** `postgresTimeout`, and Sequelize's own pool giving up on a free connection. */
export function sequelizeTimeout(error: unknown): 'statement' | 'connection' | undefined {
  if ((error as Loose | undefined)?.name === 'SequelizeConnectionAcquireTimeoutError')
    return 'connection'
  return postgresTimeout(error)
}
