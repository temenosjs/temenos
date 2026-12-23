/** Thrown when Cashfree refuses a request. `retryable` is true for 429 and 5xx. */
export class CashfreeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Cashfree's error code, when it sent one. */
    readonly code: string | undefined,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'CashfreeError'
  }
}
