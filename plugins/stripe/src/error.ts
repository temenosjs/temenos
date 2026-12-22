/** Thrown when Stripe refuses a request. `retryable` is true for 429 and 5xx. */
export class StripeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Stripe's error `code`, when it sent one (`resource_missing`, `charge_already_refunded`). */
    readonly code: string | undefined,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'StripeError'
  }
}
