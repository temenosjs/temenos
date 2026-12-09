/** One failed check on one field. `path` is a dotted field path such as `dueAt` or `items.0.qty`. */
export interface ValidationIssue {
  readonly path: string
  readonly message: string
}

/**
 * Thrown by cross-field rules (`refine`). Carries every failed rule so the error handler can list
 * them all in the `fields` array of a `VALIDATION_FAILED` response.
 */
export class ValidationIssuesError extends Error {
  override readonly name = 'ValidationIssuesError'

  constructor(readonly issues: readonly ValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '))
  }
}
