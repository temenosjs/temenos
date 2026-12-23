import { TemenosConfigError } from '../errors/config-error'
import { NotFoundException } from '../errors/exceptions'
import { event } from '../events'
import type { Plan, Subscription, SubscriptionsProvider } from '../plugins/contracts'
import { t } from '../schemas/t'
import { inCurrency, isTrial } from './plans'
import { checkUrl, type ProviderChoice, paymentsProvider, REFERENCE } from './provider'

const date = t.Union([t.String(), t.Null()])

/**
 * Emitted whenever a subscription changes: it started, its trial ended, it renewed, a charge
 * failed, the plan changed, it was cancelled or it ended. The data is the whole subscription as the
 * provider has it, so one listener that saves it keeps your row right. Delivered at least once and
 * not always in order: ignore one whose `checkedAt` is older than what you saved.
 */
export const SubscriptionChanged = event(
  'subscription.changed',
  t.Object({
    id: t.String(),
    provider: t.String(),
    reference: t.String(),
    plan: t.String(),
    quantity: t.Integer(),
    state: t.Union([
      t.Literal('pending'),
      t.Literal('trialing'),
      t.Literal('active'),
      t.Literal('past_due'),
      t.Literal('unpaid'),
      t.Literal('paused'),
      t.Literal('ended'),
    ]),
    access: t.Boolean(),
    amount: t.Integer(),
    currency: t.String(),
    periodEnd: date,
    trialEnd: date,
    cancelsAt: date,
    customerId: date,
    checkedAt: t.String(),
  }),
)

/**
 * Emitted each time a subscription is charged: the first payment and every renewal. `amount` is
 * what was paid, in minor units; `paymentId` is the provider's id of it (a Stripe invoice, a
 * Razorpay payment), the same if the event is delivered again.
 */
export const SubscriptionPaid = event(
  'subscription.paid',
  t.Object({
    subscriptionId: t.String(),
    provider: t.String(),
    reference: t.String(),
    plan: t.String(),
    paymentId: t.String(),
    amount: t.Integer(),
    currency: t.String(),
    periodEnd: date,
  }),
)

/**
 * Emitted each time a renewal is declined. The provider tries again at `retryAt`; `null` means it
 * will not, or that the provider does not say when (Paddle). A good moment to send the customer to `subscriptions.manage()` to change the card.
 */
export const SubscriptionPaymentFailed = event(
  'subscription.payment.failed',
  t.Object({
    subscriptionId: t.String(),
    provider: t.String(),
    reference: t.String(),
    plan: t.String(),
    amount: t.Integer(),
    currency: t.String(),
    retryAt: date,
  }),
)

/** What a customer subscribes to, and where they land afterwards. */
export interface StartSubscription extends ProviderChoice {
  /** One of your `definePlans()`. */
  plan: Plan
  /** Needed when the plan has prices in several currencies. */
  currency?: string
  /** Your own id for who is subscribing (a tenant's or member's id). Comes back on every event. 1 to 40 characters. */
  reference: string
  /** Seats, branches: the price is charged this many times. Default 1. */
  quantity?: number
  /** Instead of the plan's own trial: `0` for someone who had one already. */
  trialDays?: number
  /** Filled in on the page of Stripe and Paddle. Razorpay asks the customer. */
  customerEmail?: string
  /** `customerId` of an earlier subscription, so Stripe and Paddle reuse the customer. Razorpay ignores it. */
  customerId?: string
  /** Where the customer lands after subscribing. Razorpay shows its own confirmation: ignored there. */
  successUrl: string
  /** Where the customer lands when they leave. Razorpay has no such page: ignored there. */
  cancelUrl: string
}

function providerOf(method: string, name?: string): SubscriptionsProvider {
  const { subscriptions } = paymentsProvider(`subscriptions.${method}`, name)
  if (!subscriptions) {
    throw new TemenosConfigError(
      `subscriptions.${method}(): this Payments provider has no subscriptions. @temenosjs/stripe, @temenosjs/razorpay (both from 1.1.0) and @temenosjs/paddle have them.`,
    )
  }
  return subscriptions
}

function checkQuantity(method: string, quantity: number): void {
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new TemenosConfigError(
      `subscriptions.${method}(): quantity must be a whole number, 1 or more; got ${quantity}.`,
    )
  }
}

/**
 * Plans that renew by themselves, on Stripe, Razorpay or Paddle. The customer enters a card once, on the
 * provider's page; the provider saves it, charges it every period and retries a declined charge.
 * Your app hears about it as events. Nothing is stored for you: save `SubscriptionChanged` in your
 * own table and check `access` there.
 *
 * An app with several providers names one in each call: `{ provider: 'razorpay' }`.
 *
 * @example
 * import { subscriptions } from 'temenos'
 * import { plans } from './plans'
 *
 * const { url } = await subscriptions.start({
 *   plan: plans.branch,
 *   currency: 'INR',
 *   reference: library.id,
 *   successUrl: 'https://library.example.com/billing?done',
 *   cancelUrl: 'https://library.example.com/billing',
 * })
 */
export const subscriptions = {
  /** Starts a subscription: send the customer to `url`. Its id arrives with `SubscriptionChanged`. */
  async start(request: StartSubscription): Promise<{ url: string }> {
    const plan = inCurrency('subscriptions.start', request.plan, request.currency)
    const quantity = request.quantity ?? 1
    const trialDays = request.trialDays ?? request.plan.trialDays ?? 0
    checkQuantity('start', quantity)
    if (!isTrial(trialDays)) {
      throw new TemenosConfigError(
        `subscriptions.start(): trialDays must be a whole number from 0 to 730; got ${trialDays}.`,
      )
    }
    if (!REFERENCE.test(request.reference)) {
      throw new TemenosConfigError(
        `subscriptions.start(): reference must be 1 to 40 letters, digits and . _ : - (your own id for who subscribes); got '${request.reference}'.`,
      )
    }
    const { successUrl, cancelUrl } = request
    checkUrl('subscriptions.start', 'successUrl', successUrl)
    checkUrl('subscriptions.start', 'cancelUrl', cancelUrl)
    return providerOf('start', request.provider).start({
      plan,
      quantity,
      trialDays,
      reference: request.reference,
      ...(request.customerEmail && { customerEmail: request.customerEmail }),
      ...(request.customerId && { customerId: request.customerId }),
      successUrl,
      cancelUrl,
    })
  },

  /** The subscription as the provider has it now; `null` for an id it does not know. */
  async get(id: string, options: ProviderChoice = {}): Promise<Subscription | null> {
    return providerOf('get', options.provider).get(id)
  },

  /**
   * Moves to another plan, another quantity, or both, at once. The provider works out the difference
   * for the rest of the period. The plan needs a price in the currency the customer already pays in.
   */
  async change(
    id: string,
    change: { plan?: Plan; quantity?: number } & ProviderChoice,
  ): Promise<Subscription> {
    if (!change.plan && change.quantity === undefined) {
      throw new TemenosConfigError('subscriptions.change(): give a plan, a quantity or both.')
    }
    if (change.quantity !== undefined) checkQuantity('change', change.quantity)
    const provider = providerOf('change', change.provider)
    const quantity = change.quantity !== undefined && { quantity: change.quantity }
    if (!change.plan) return provider.change(id, { ...quantity })
    const now = await provider.get(id)
    if (!now) throw new NotFoundException(`Subscription ${id} not found`)
    const plan = inCurrency('subscriptions.change', change.plan, now.currency)
    return provider.change(id, { plan, ...quantity })
  },

  /**
   * Stops it renewing: the customer keeps what they paid for until the period ends. `{ now: true }`
   * ends it at once. Neither refunds anything.
   */
  async cancel(
    id: string,
    options: { now?: boolean } & ProviderChoice = {},
  ): Promise<Subscription> {
    return providerOf('cancel', options.provider).cancel(id, { now: options.now === true })
  },

  /** Takes back a cancellation that has not happened yet. Razorpay cannot. */
  async uncancel(id: string, options: ProviderChoice = {}): Promise<Subscription> {
    return providerOf('uncancel', options.provider).uncancel(id)
  },

  /** The provider's page where the customer changes the saved card. Send them to `url`. */
  async manage(
    id: string,
    options: { returnUrl: string } & ProviderChoice,
  ): Promise<{ url: string }> {
    checkUrl('subscriptions.manage', 'returnUrl', options.returnUrl)
    return providerOf('manage', options.provider).manage(id, { returnUrl: options.returnUrl })
  },
}
