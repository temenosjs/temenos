import type { DatabaseViolation } from 'temenos'
import { postgresClassifier } from './postgres'

/** MikroORM looks at an entity before it writes it: a missing value, or one of another type. */
const REQUIRED = /^Value for [^\s]+\.([^\s.]+) is required, /
const WRONG_TYPE = /^Trying to set [^\s]+\.([^\s.]+) of type '/

/** `postgresClassifier`, and MikroORM's own checks, which stop the write before the database sees it. */
export function mikroOrmClassifier(error: unknown): DatabaseViolation | undefined {
  const found = postgresClassifier(error)
  if (found || !(error instanceof Error) || error.name !== 'ValidationError') return found
  const missing = REQUIRED.exec(error.message)?.[1]
  if (missing) return { kind: 'not-null', fields: [missing] }
  const wrong = WRONG_TYPE.exec(error.message)?.[1]
  return wrong ? { kind: 'check', fields: [wrong] } : undefined
}
