import { ValidationIssuesError } from '../validation/issues'
import type { TSchema } from './internal'
import { t } from './t'

/** One cross-field rule. `check` returns `true` when the value is valid. */
export interface RefineRule<Value> {
  /** The field the problem is reported on, for example `'dueAt'`. */
  path: string
  /** What to tell the client. */
  message: string
  check: (value: Value) => boolean
}

/**
 * Adds rules that compare fields to each other. The plain schema runs first; if it passes, every
 * rule runs and all failures are reported together, each on its own field.
 *
 * @example
 * import { t } from 'temenos'
 * import { refine } from 'temenos/schemas'
 *
 * const LoanInput = refine(t.Object({ borrowedAt: t.Date(), dueAt: t.Date() }), [
 *   { path: 'dueAt', message: 'dueAt must be after borrowedAt', check: (v) => v.dueAt > v.borrowedAt },
 * ])
 */
export function refine<const Schema extends TSchema>(
  schema: Schema,
  rules: readonly RefineRule<Schema['static']>[],
) {
  return t
    .Transform(schema)
    .Decode((value): Schema['static'] => {
      const issues = rules
        .filter((rule) => !rule.check(value as Schema['static']))
        .map(({ path, message }) => ({ path, message }))
      if (issues.length > 0) throw new ValidationIssuesError(issues)
      return value as Schema['static']
    })
    .Encode((value) => value as never)
}
