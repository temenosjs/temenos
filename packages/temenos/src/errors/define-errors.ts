import { TemenosConfigError } from './config-error'
import { EXCEPTION_BY_STATUS } from './exceptions'
import { HttpException, type HttpExceptionOptions } from './http-exception'

/** One entry of `errors({...})`: `[status, default message, { constraint }?]`. */
export type ErrorEntry = readonly [
  status: number,
  message: string,
  options?: {
    /**
     * A database constraint name. When a query breaks it, the client gets this error instead of
     * `DUPLICATE` / `REFERENCE_ERROR` / `BAD_REQUEST`. List the `errors()` object in a module's or
     * route's `errors` option so the app can find it.
     */
    constraint?: string
  },
]

/** What `errors({...})` returns for one entry: call it to get the exception to throw. */
export type ErrorFactory<Code extends string, Status extends number> = {
  (
    message?: string,
    options?: Omit<HttpExceptionOptions, 'code'>,
  ): HttpException & { readonly code: Code; readonly status: Status }
  readonly code: Code
  readonly status: Status
  /** The database constraint that maps to this error, if one was given. */
  readonly constraint: string | undefined
}

/**
 * Declares a module's errors once. Each entry becomes a function that builds the matching
 * built-in exception (409 → `ConflictException`) with your `code`.
 *
 * @example
 * import { errors } from 'temenos'
 *
 * export const LoanError = errors({
 *   ALREADY_BORROWED: [409, 'This book is already on loan', { constraint: 'one_active_loan_per_book' }],
 *   LIMIT_REACHED: [409, 'You can borrow at most 3 books'],
 * })
 *
 * throw LoanError.LIMIT_REACHED()
 * throw LoanError.LIMIT_REACHED('Custom message', { details: { max: 3 } })
 */
export function errors<const Map extends Record<string, ErrorEntry>>(
  map: Map,
): { [Code in keyof Map & string]: ErrorFactory<Code, Map[Code][0]> } {
  const result: Record<string, unknown> = {}
  for (const [code, entry] of Object.entries(map)) {
    if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) {
      throw new TemenosConfigError(
        `Error code '${code}' must be UPPER_SNAKE_CASE, for example 'LIMIT_REACHED'.`,
      )
    }
    const [status, message, options] = entry
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new TemenosConfigError(
        `Error '${code}' has status ${status}; use a whole number from 400 to 599.`,
      )
    }
    const Exception = EXCEPTION_BY_STATUS[status]
    const factory = (text?: string, extra: Omit<HttpExceptionOptions, 'code'> = {}) =>
      Exception
        ? new Exception(text ?? message, { ...extra, code })
        : new HttpException(text ?? message, status, { ...extra, code })
    result[code] = Object.assign(factory, { code, status, constraint: options?.constraint })
  }
  return result as never
}
