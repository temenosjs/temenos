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
import {
  type Call,
  type CustomData,
  checkoutUrl,
  customerFor,
  orNull,
  type TaxMode,
  type Transaction,
  totalOf,
} from './api'

interface PaddleSubscription {
  id: string
  status: string
  customer_id: string
  currency_code: string
  next_billed_at?: string | null
  current_billing_period?: { ends_at: string } | null
  scheduled_change?: { action: string; effective_at: string } | null
  custom_data?: CustomData | null
  items: {
    quantity: number
    trial_dates?: { ends_at: string } | null
    price: {
      id: string
      unit_price: { amount: string }
      custom_data?: CustomData | null
    }
  }[]
}

const STATES: Record<string, SubscriptionState> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  paused: 'paused',
  canceled: 'ended',
}

const CYCLES: Record<BillingPeriod, { interval: string; frequency: number }> = {
  week: { interval: 'week', frequency: 1 },
  month: { interval: 'month', frequency: 1 },
  quarter: { interval: 'month', frequency: 3 },
  year: { interval: 'year', frequency: 1 },
}

function toSubscription(s: PaddleSubscription, checkedAt: string): Subscription {
  const item = s.items[0]
  // a status Paddle adds later gives no access until it is known here
  const state = STATES[s.status] ?? 'pending'
  return {
    id: s.id,
    provider: 'paddle',
    reference: s.custom_data?.temenos_reference ?? '',
    plan: item?.price.custom_data?.temenos_plan ?? s.custom_data?.temenos_plan ?? '',
    quantity: item?.quantity ?? 1,
    state,
    access: state === 'trialing' || state === 'active' || state === 'past_due',
    amount: Number(item?.price.unit_price.amount ?? 0),
    currency: s.currency_code,
    periodEnd: s.current_billing_period?.ends_at ?? s.next_billed_at ?? null,
    trialEnd: item?.trial_dates?.ends_at ?? null,
    cancelsAt: s.scheduled_change?.action === 'cancel' ? s.scheduled_change.effective_at : null,
    customerId: s.customer_id,
    checkedAt,
  }
}

export interface SellOptions {
  taxMode: TaxMode
  taxCategory: string
  /** The app's own page for the checkout, when it does not use the default payment link. */
  page?: string
}

/** Subscriptions on Paddle Billing, and what its webhook events mean for them. */
export function paddleSubscriptions(call: Call, sell: SellOptions) {
  const path = (id: string) => `/subscriptions/${encodeURIComponent(id)}`

  /** Asks, noting the time before: what comes back is at least that new. */
  async function ask(work: () => Promise<PaddleSubscription>): Promise<Subscription> {
    const checkedAt = new Date().toISOString()
    return toSubscription(await work(), checkedAt)
  }

  const raw = (id: string) => call<PaddleSubscription>('GET', path(id))

  /**
   * A plan as a price that lives on this one subscription. Nothing has to exist in Paddle's catalog,
   * and a new amount in `definePlans()` leaves old subscribers on theirs.
   */
  const priceOf = (plan: BillingPlan) => ({
    description: `temenos plan ${plan.id}`,
    name: plan.name,
    unit_price: { amount: String(plan.amount), currency_code: plan.currency },
    billing_cycle: CYCLES[plan.every],
    tax_mode: sell.taxMode,
    quantity: { minimum: 1, maximum: 999_999_999 }, // Paddle stops at 100 unless told
    custom_data: { temenos_plan: plan.id },
    product: { name: plan.name, tax_category: sell.taxCategory },
  })

  const provider: SubscriptionsProvider = {
    async start(request) {
      const customer =
        request.customerId ??
        (request.customerEmail && (await customerFor(call, request.customerEmail)))
      const made = await call<Transaction>('POST', '/transactions', {
        items: [
          {
            quantity: request.quantity,
            price: {
              ...priceOf(request.plan),
              ...(request.trialDays > 0 && {
                trial_period: { interval: 'day', frequency: request.trialDays },
              }),
            },
          },
        ],
        currency_code: request.plan.currency,
        ...(customer && { customer_id: customer }),
        // Paddle copies this to the subscription
        custom_data: {
          temenos_reference: request.reference,
          temenos_plan: request.plan.id,
          temenos_success_url: request.successUrl,
          temenos_cancel_url: request.cancelUrl,
        },
        ...(sell.page && { checkout: { url: sell.page } }),
      })
      return { url: checkoutUrl(made) }
    },

    get: (id) => orNull(ask(() => raw(id))),

    async change(id, { plan, quantity }) {
      const now = await raw(id)
      const item = now.items[0]
      return ask(() =>
        call('PATCH', path(id), {
          items: [
            {
              quantity: quantity ?? item?.quantity ?? 1,
              ...(plan ? { price: priceOf(plan) } : { price_id: item?.price.id }),
            },
          ],
          // the difference is paid now; when the card is declined nothing changes. In a trial there
          // is nothing to settle, and Paddle takes no other mode
          proration_billing_mode:
            now.status === 'trialing' ? 'do_not_bill' : 'prorated_immediately',
          on_payment_failure: 'prevent_change',
        }),
      )
    },

    cancel: (id, { now }) =>
      ask(() =>
        call('POST', `${path(id)}/cancel`, {
          effective_from: now ? 'immediately' : 'next_billing_period',
        }),
      ),

    uncancel: (id) => ask(() => call('PATCH', path(id), { scheduled_change: null })),

    async manage(id) {
      const { customer_id } = await raw(id)
      const session = await call<{ urls: { general: { overview: string } } }>(
        'POST',
        `/customers/${encodeURIComponent(customer_id)}/portal-sessions`,
        { subscription_ids: [id] },
      )
      return { url: session.urls.general.overview }
    },
  }

  /** Emits what a `subscription.*` event means. */
  async function changed(id: string): Promise<void> {
    // the event's copy may be old by now: ask for the subscription as it is
    const subscription = await ask(() => raw(id))
    if (subscription.reference) emit(SubscriptionChanged, subscription)
  }

  /** Emits what a payment for a subscription means. */
  async function charged(id: string, transaction: Transaction, paid: boolean): Promise<void> {
    const amount = totalOf(transaction)
    // a trial starts with a payment of nothing; a refusal while the customer is at the page, or
    // while changing plan, is seen there
    if (paid ? amount === 0 : transaction.origin !== 'subscription_recurring') return
    const subscription = await ask(() => raw(id))
    if (!subscription.reference) return // made elsewhere: not this app's
    const about = {
      subscriptionId: id,
      provider: 'paddle',
      reference: subscription.reference,
      plan: subscription.plan,
      amount,
      currency: transaction.currency_code,
    }
    if (paid) {
      emit(SubscriptionPaid, {
        ...about,
        paymentId: transaction.id,
        periodEnd: subscription.periodEnd,
      })
    } else {
      emit(SubscriptionPaymentFailed, { ...about, retryAt: null }) // Paddle does not say when
    }
  }

  return { provider, changed, charged }
}
