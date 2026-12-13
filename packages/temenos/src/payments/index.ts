import { TemenosConfigError } from '../errors/config-error'
import { event } from '../events'
import {
  type Checkout,
  type CheckoutRequest,
  type Payment,
  Payments,
  type PaymentsProvider,
  type Refund,
} from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'
import { t } from '../schemas/t'

const REFERENCE = /^[A-Za-z0-9_.:-]{1,40}$/
const CURRENCY = /^[A-Z]{3}$/

/**
 * Emitted when a customer has paid. `paymentId` is the checkout id `payments.checkout()` returned,
 * `reference` is yours, `amount` is in minor units. Delivered at least once: handle it idempotently.
 */
export const PaymentSucceeded = event(
  'payment.succeeded',
  t.Object({
    paymentId: t.String(),
    reference: t.String(),
    amount: t.Integer(),
    currency: t.String(),
  }),
)

/**
 * Emitted when a checkout ends without payment: the customer's bank declined it (`failed`), the
 * link ran out (`expired`), or it was cancelled (`cancelled`). Amount is what was asked for.
 */
export const PaymentFailed = event(
  'payment.failed',
  t.Object({
    paymentId: t.String(),
    reference: t.String(),
    amount: t.Integer(),
    currency: t.String(),
    reason: t.Union([t.Literal('failed'), t.Literal('expired'), t.Literal('cancelled')]),
  }),
)

/** Emitted when a refund is made (from the dashboard or `payments.refund()`). `amount` is the refunded part. */
export const PaymentRefunded = event(
  'payment.refunded',
  t.Object({
    paymentId: t.String(),
    reference: t.String(),
    amount: t.Integer(),
    currency: t.String(),
  }),
)

function providerOf(method: string): PaymentsProvider {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `payments.${method}() was called outside a request or job, so there is no app to find the Payments provider in. Call it from a route handler, a service called by one, or a job.`,
    )
  }
  const provider = getProvider(registry, Payments)
  if (!provider) {
    throw new TemenosConfigError(
      `payments.${method}() needs a Payments provider. Run 'tmn add stripe' or 'tmn add razorpay', or install one with .use().`,
    )
  }
  return provider
}

function checkRequest(request: CheckoutRequest): void {
  const bad = (what: string): never => {
    throw new TemenosConfigError(`payments.checkout(): ${what}.`)
  }
  if (!Number.isSafeInteger(request.amount) || request.amount < 1) {
    bad(
      `amount must be a whole number of minor units (paise, cents), 1 or more; got ${request.amount}`,
    )
  }
  if (!CURRENCY.test(request.currency)) {
    bad(`currency must be a three-letter upper-case code such as 'INR'; got '${request.currency}'`)
  }
  if (!REFERENCE.test(request.reference)) {
    bad(
      `reference must be 1 to 40 letters, digits and . _ : - (your own id for what is paid); got '${request.reference}'`,
    )
  }
  for (const key of ['successUrl', 'cancelUrl'] as const) {
    let url: URL | undefined
    try {
      url = new URL(request[key])
    } catch {}
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
      bad(`${key} must be a full http(s) address; got '${request[key]}'`)
    }
  }
}

/**
 * Takes payment on the provider's hosted page (Stripe Checkout, a Razorpay Payment Link). Card
 * details never touch your server. Send the customer to `checkout().url`; when they pay, the
 * provider calls the plugin's webhook route and the app emits `PaymentSucceeded`. The provider is
 * the record of payments: nothing is stored in your database, so keep your own row keyed by `reference`.
 *
 * @example
 * import { payments } from 'temenos'
 *
 * const { url } = await payments.checkout({
 *   amount: 25_000, // 250.00 INR
 *   currency: 'INR',
 *   reference: `fine-${fine.id}`,
 *   description: 'Late fee for Dune',
 *   successUrl: 'https://library.example.com/fines/paid',
 *   cancelUrl: 'https://library.example.com/fines',
 * })
 */
export const payments = {
  /** Starts a checkout. */
  async checkout(request: CheckoutRequest): Promise<Checkout> {
    checkRequest(request)
    return providerOf('checkout').checkout(request)
  },
  /** Where a checkout stands, asked of the provider; `null` for an id it does not know. */
  async get(id: string): Promise<Payment | null> {
    return providerOf('get').get(id)
  },
  /** Refunds a paid checkout: all of it, or `amount` minor units. */
  async refund(id: string, options: { amount?: number } = {}): Promise<Refund> {
    if (
      options.amount !== undefined &&
      (!Number.isSafeInteger(options.amount) || options.amount < 1)
    ) {
      throw new TemenosConfigError(
        `payments.refund(): amount must be a whole number of minor units, 1 or more; got ${options.amount}.`,
      )
    }
    return providerOf('refund').refund(id, options)
  },
}
