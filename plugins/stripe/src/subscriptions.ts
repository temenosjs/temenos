import {
  type BillingPeriod,
  type BillingPlan,
  emit,
  type Subscription,
  SubscriptionChanged,
  SubscriptionPaid,
  SubscriptionPaymentFailed,
  type SubscriptionState,
  type SubscriptionsProvider,
} from 'temenos'
import { StripeError } from './error'

type Call = <T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  params?: Record<string, unknown>,
) => Promise<T>

interface StripeSubscription {
  id: string
  status: string
  customer?: string | { id: string } | null
  metadata?: Record<string, string> | null
  cancel_at?: number | null
  cancel_at_period_end?: boolean
  trial_end?: number | null
  /** Before API version 2025-03-31 the period was here; since then it is on the items. */
  current_period_end?: number | null
  items: {
    data: {
      id: string
      quantity?: number | null
      current_period_end?: number | null
      price: {
        id: string
        currency: string
        unit_amount?: number | null
        metadata?: Record<string, string> | null
      }
    }[]
  }
}

interface Invoice {
  id: string
  amount_paid?: number | null
  amount_due?: number | null
  currency: string
  next_payment_attempt?: number | null
  /** Before API version 2025-03-31; since then under `parent`. */
  subscription?: string | null
  parent?: { subscription_details?: { subscription?: string | null } | null } | null
}

const STATES: Record<string, SubscriptionState> = {
  incomplete: 'pending',
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'unpaid',
  paused: 'paused',
  canceled: 'ended',
  incomplete_expired: 'ended',
}

const RECURRING: Record<BillingPeriod, { interval: string; interval_count: number }> = {
  week: { interval: 'week', interval_count: 1 },
  month: { interval: 'month', interval_count: 1 },
  quarter: { interval: 'month', interval_count: 3 },
  year: { interval: 'year', interval_count: 1 },
}

const iso = (seconds: number | null | undefined) =>
  seconds ? new Date(seconds * 1000).toISOString() : null

function toSubscription(s: StripeSubscription, checkedAt: string): Subscription {
  const item = s.items.data[0]
  // a status Stripe adds later gives no access until it is known here
  const state = STATES[s.status] ?? 'pending'
  const periodEnd = item?.current_period_end ?? s.current_period_end
  return {
    id: s.id,
    provider: 'stripe',
    reference: s.metadata?.temenos_reference ?? '',
    // the price says which plan it is, also after a customer switched plans in Stripe's portal
    plan: item?.price.metadata?.temenos_plan ?? s.metadata?.temenos_plan ?? '',
    quantity: item?.quantity ?? 1,
    state,
    access: state === 'trialing' || state === 'active' || state === 'past_due',
    amount: item?.price.unit_amount ?? 0,
    currency: (item?.price.currency ?? '').toUpperCase(),
    periodEnd: iso(periodEnd),
    trialEnd: iso(s.trial_end),
    cancelsAt:
      state === 'ended' ? null : iso(s.cancel_at ?? (s.cancel_at_period_end ? periodEnd : null)),
    customerId: typeof s.customer === 'string' ? s.customer : (s.customer?.id ?? null),
    checkedAt,
  }
}

/** Subscriptions on Stripe Billing, and what its webhook events mean for them. */
export function stripeSubscriptions(call: Call) {
  const path = (id: string) => `/v1/subscriptions/${encodeURIComponent(id)}`

  /** Asks, noting the time before: what comes back is at least that new. */
  async function ask(work: () => Promise<StripeSubscription>): Promise<Subscription> {
    const checkedAt = new Date().toISOString()
    return toSubscription(await work(), checkedAt)
  }

  const read = (id: string) => ask(() => call<StripeSubscription>('GET', path(id)))

  /** Price ids by lookup key, for this process. */
  const prices = new Map<string, Promise<string>>()

  /**
   * The Stripe price of a plan, made on first use. The lookup key holds everything that cannot be
   * changed on a price, so a new amount in `definePlans()` is a new price and old subscribers keep theirs.
   */
  function priceOf(plan: BillingPlan): Promise<string> {
    const key = `temenos:${plan.id}:${plan.currency}:${plan.amount}:${plan.every}`
    let price = prices.get(key)
    if (!price) {
      price = findOrMakePrice(plan, key)
      prices.set(key, price)
      price.catch(() => prices.delete(key))
    }
    return price
  }

  async function findOrMakePrice(plan: BillingPlan, key: string): Promise<string> {
    const find = async () =>
      (
        await call<{ data: { id: string }[] }>('GET', '/v1/prices', {
          lookup_keys: [key],
          active: true,
          limit: 1,
        })
      ).data[0]?.id
    const found = await find()
    if (found) return found
    const product = `temenos_${plan.id}`
    try {
      await call('POST', '/v1/products', {
        id: product,
        name: plan.name,
        metadata: { temenos_plan: plan.id },
      })
    } catch (error) {
      // the plan's product is there already: this is another price of it
      if (!(error instanceof StripeError && error.code === 'resource_already_exists')) throw error
    }
    try {
      const made = await call<{ id: string }>('POST', '/v1/prices', {
        product,
        currency: plan.currency.toLowerCase(),
        unit_amount: plan.amount,
        recurring: RECURRING[plan.every],
        lookup_key: key,
        metadata: { temenos_plan: plan.id },
      })
      return made.id
    } catch (error) {
      // another instance made it in the meantime: a lookup key belongs to one price
      const theirs = error instanceof StripeError && error.status === 400 ? await find() : undefined
      if (theirs) return theirs
      throw error
    }
  }

  const provider: SubscriptionsProvider = {
    async start(request) {
      const metadata = {
        temenos_reference: request.reference,
        temenos_plan: request.plan.id,
      }
      const session = await call<{ url?: string | null }>('POST', '/v1/checkout/sessions', {
        mode: 'subscription',
        line_items: [{ price: await priceOf(request.plan), quantity: request.quantity }],
        subscription_data: {
          metadata,
          ...(request.trialDays > 0 && { trial_period_days: request.trialDays }),
        },
        success_url: request.successUrl,
        cancel_url: request.cancelUrl,
        client_reference_id: request.reference,
        // Stripe takes one or the other
        ...(request.customerId
          ? { customer: request.customerId }
          : { customer_email: request.customerEmail }),
      })
      if (!session.url)
        throw new StripeError('Stripe returned no checkout url', 502, undefined, true)
      return { url: session.url }
    },

    async get(id) {
      try {
        return await read(id)
      } catch (error) {
        if (error instanceof StripeError && error.status === 404) return null
        throw error
      }
    },

    async change(id, { plan, quantity }) {
      const now = await call<StripeSubscription>('GET', path(id))
      const item = now.items.data[0]
      const price = plan && (await priceOf(plan))
      return ask(() =>
        call('POST', path(id), {
          items: [{ id: item?.id, price, quantity: quantity ?? item?.quantity }],
          // the difference is paid now; when the card is declined nothing changes
          proration_behavior: 'always_invoice',
          payment_behavior: 'error_if_incomplete',
          ...(plan && { metadata: { temenos_plan: plan.id } }),
        }),
      )
    },

    cancel: (id, { now }) =>
      ask(() =>
        now ? call('DELETE', path(id)) : call('POST', path(id), { cancel_at_period_end: true }),
      ),

    async uncancel(id) {
      const now = await call<StripeSubscription>('GET', path(id))
      // the customer portal may have set a date instead; Stripe takes one of the two per request
      const byDate = !now.cancel_at_period_end && now.cancel_at
      return ask(() =>
        call('POST', path(id), byDate ? { cancel_at: '' } : { cancel_at_period_end: false }),
      )
    },

    async manage(id, { returnUrl }) {
      const { customerId } = await read(id)
      return {
        url: (
          await call<{ url: string }>('POST', '/v1/billing_portal/sessions', {
            customer: customerId,
            return_url: returnUrl,
          })
        ).url,
      }
    },
  }

  /** Emits what a webhook event means for a subscription. `false`: it is not about one. */
  async function handle(type: string, object: Record<string, unknown>): Promise<boolean> {
    if (type.startsWith('customer.subscription.')) {
      // the event's copy may be old (Stripe does not keep the order): ask for the subscription as it is
      const subscription = await read(String(object.id))
      if (subscription.reference) emit(SubscriptionChanged, subscription)
      return true
    }
    if (type !== 'invoice.paid' && type !== 'invoice.payment_failed') return false
    const invoice = object as unknown as Invoice
    const id = invoice.parent?.subscription_details?.subscription ?? invoice.subscription
    if (!id) return true
    const subscription = await read(id)
    if (!subscription.reference) return true // made elsewhere: not this app's
    const about = {
      subscriptionId: id,
      provider: 'stripe',
      reference: subscription.reference,
      plan: subscription.plan,
      currency: invoice.currency.toUpperCase(),
    }
    if (type === 'invoice.paid') {
      // a trial starts with an invoice of nothing
      if (!invoice.amount_paid) return true
      emit(SubscriptionPaid, {
        ...about,
        paymentId: invoice.id,
        amount: invoice.amount_paid,
        periodEnd: subscription.periodEnd,
      })
    } else if (subscription.state !== 'pending') {
      // while pending, the customer is still on the payment page and sees the refusal there
      emit(SubscriptionPaymentFailed, {
        ...about,
        amount: invoice.amount_due ?? 0,
        retryAt: iso(invoice.next_payment_attempt),
      })
    }
    return true
  }

  return { provider, handle }
}
