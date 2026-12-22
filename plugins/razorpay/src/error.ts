/** Thrown when Razorpay refuses a request. `retryable` is true for 429 and 5xx. */
export class RazorpayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Razorpay's error `code` (`BAD_REQUEST_ERROR`), when it sent one. */
    readonly code: string | undefined,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'RazorpayError'
  }
}
