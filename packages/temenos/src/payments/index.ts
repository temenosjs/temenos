import { TemenosConfigError } from '../errors/config-error'
import { event } from '../events'
import type { Checkout, CheckoutRequest, Payment, Refund } from '../plugins/contracts'
import { t } from '../schemas/t'
import { checkUrl, isAmount, type ProviderChoice, paymentsProvider, REFERENCE } from './provider'

export { definePlans } from './plans'
export type { ProviderChoice } from './provider'
export type { StartSubscription } from './subscriptions'
export {
  SubscriptionChanged,
  SubscriptionPaid,
  SubscriptionPaymentFailed,
  subscriptions,
} from './subscriptions'

const CURRENCY = /^[A-Z]{3}$/

/** Which plugin the event came from. Optional: older events in an outbox have none. */
const provider = t.Optional(t.String())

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
    provider,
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
    provider,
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
    provider,
  }),
)

function checkRequest(request: CheckoutRequest): void {
  const bad = (what: string): never => {
    throw new TemenosConfigError(`payments.checkout(): ${what}.`)
  }
  if (!isAmount(request.amount)) {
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
    checkUrl('payments.checkout', key, request[key])
  }
}

/**
 * Takes payment on the provider's hosted page (Stripe Checkout, a Razorpay Payment Link, PayPal). Card
 * details never touch your server. Send the customer to `checkout().url`; when they pay, the
 * provider calls the plugin's webhook route and the app emits `PaymentSucceeded`. The provider is
 * the record of payments: nothing is stored in your database, so keep your own row keyed by `reference`.
 *
 * An app with several providers (Stripe and Razorpay) names one in each call: `{ provider: 'razorpay' }`.
 * With one provider, leave it out. For plans that renew, see `subscriptions`.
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
  async checkout(request: CheckoutRequest & ProviderChoice): Promise<Checkout> {
    checkRequest(request)
    const { provider, ...rest } = request
    return paymentsProvider('payments.checkout', provider).checkout(rest)
  },
  /** Where a checkout stands, asked of the provider; `null` for an id it does not know. */
  async get(id: string, options: ProviderChoice = {}): Promise<Payment | null> {
    return paymentsProvider('payments.get', options.provider).get(id)
  },
  /** Refunds a paid checkout: all of it, or `amount` minor units. */
  async refund(id: string, options: { amount?: number } & ProviderChoice = {}): Promise<Refund> {
    const { provider, ...rest } = options
    if (rest.amount !== undefined && !isAmount(rest.amount)) {
      throw new TemenosConfigError(
        `payments.refund(): amount must be a whole number of minor units, 1 or more; got ${rest.amount}.`,
      )
    }
    return paymentsProvider('payments.refund', provider).refund(id, rest)
  },
}
