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
import { RazorpayError } from './error'

type Call = <T>(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
) => Promise<T>

interface RazorpaySubscription {
  id: string
  plan_id: string
  status: string
  quantity?: number | null
  customer_id?: string | null
  current_end?: number | null
  charge_at?: number | null
  start_at?: number | null
  short_url?: string | null
  /** Razorpay sends `[]` for no notes. */
  notes?: Record<string, string> | unknown[] | null
}

interface RazorpayPlan {
  id: string
  item: { amount: number; currency: string }
  notes?: Record<string, string> | unknown[] | null
}

const STATES: Record<string, SubscriptionState> = {
  created: 'pending',
  authenticated: 'pending', // or 'trialing', see toSubscription
  active: 'active',
  pending: 'past_due', // Razorpay's word for a charge that failed and is tried again
  halted: 'unpaid',
  paused: 'paused',
  cancelled: 'ended',
  completed: 'ended',
  expired: 'ended',
}

/** `cycles`: Razorpay needs a number of charges; these are ten years of them. */
const PERIODS: Record<BillingPeriod, { period: string; interval: number; cycles: number }> = {
  week: { period: 'weekly', interval: 1, cycles: 520 },
  month: { period: 'monthly', interval: 1, cycles: 120 },
  quarter: { period: 'monthly', interval: 3, cycles: 40 },
  year: { period: 'yearly', interval: 1, cycles: 10 },
}

const PAGE = 100

const iso = (seconds: number | null | undefined) =>
  seconds ? new Date(seconds * 1000).toISOString() : null

const note = (notes: RazorpayPlan['notes'], name: string): string | undefined =>
  (notes as Record<string, string> | null | undefined)?.[name]

/** Subscriptions on Razorpay, and what its webhook events mean for them. */
export function razorpaySubscriptions(call: Call) {
  const path = (id: string) => `/v1/subscriptions/${encodeURIComponent(id)}`

  /** Razorpay's plans never change, so each is asked for once per process. */
  const plans = new Map<string, Promise<RazorpayPlan>>()
  const planIds = new Map<string, Promise<string>>()

  /** Keeps a promise until it fails, so a failure is tried again on the next call. */
  function once<T>(map: Map<string, Promise<T>>, key: string, work: () => Promise<T>): Promise<T> {
    let made = map.get(key)
    if (!made) {
      made = work()
      map.set(key, made)
      made.catch(() => map.delete(key))
    }
    return made
  }

  const planById = (id: string) =>
    once(plans, id, () => call<RazorpayPlan>('GET', `/v1/plans/${encodeURIComponent(id)}`))

  /**
   * The Razorpay plan of one of the app's plans, made on first use. The key holds everything that
   * cannot be changed on a plan, so a new amount in `definePlans()` is a new plan and old subscribers
   * keep theirs. Two instances may each make one at the same moment: both work.
   */
  const planIdOf = (plan: BillingPlan) => {
    const key = `temenos:${plan.id}:${plan.currency}:${plan.amount}:${plan.every}`
    return once(planIds, key, async () => {
      for (let skip = 0; ; skip += PAGE) {
        const { items } = await call<{ items: RazorpayPlan[] }>(
          'GET',
          `/v1/plans?count=${PAGE}&skip=${skip}`,
        )
        const found = items.find((p) => note(p.notes, 'temenos_key') === key)
        if (found) return found.id
        if (items.length < PAGE) break
      }
      const { period, interval } = PERIODS[plan.every]
      const made = await call<{ id: string }>('POST', '/v1/plans', {
        period,
        interval,
        item: { name: plan.name, amount: plan.amount, currency: plan.currency },
        notes: { temenos_plan: plan.id, temenos_key: key },
      })
      return made.id
    })
  }

  async function toSubscription(s: RazorpaySubscription, checkedAt: string): Promise<Subscription> {
    const plan = await planById(s.plan_id)
    // the card is saved and the first charge waits for start_at: that is the trial
    const trial = note(s.notes, 'temenos_trial') !== undefined
    const state =
      s.status === 'authenticated' && trial ? 'trialing' : (STATES[s.status] ?? 'pending')
    return {
      id: s.id,
      provider: 'razorpay',
      reference: note(s.notes, 'temenos_reference') ?? '',
      plan: note(plan.notes, 'temenos_plan') ?? '',
      quantity: s.quantity ?? 1,
      state,
      access: state === 'trialing' || state === 'active' || state === 'past_due',
      amount: plan.item.amount,
      currency: plan.item.currency.toUpperCase(),
      periodEnd: iso(s.current_end ?? (state === 'trialing' ? s.start_at : null)),
      trialEnd: trial ? iso(s.start_at) : null,
      cancelsAt: null, // Razorpay does not say that a cancellation is waiting: see cancel()
      customerId: s.customer_id ?? null,
      checkedAt,
    }
  }

  /** Asks, noting the time before: what comes back is at least that new. */
  async function ask(work: () => Promise<RazorpaySubscription>): Promise<Subscription> {
    const checkedAt = new Date().toISOString()
    return toSubscription(await work(), checkedAt)
  }

  const raw = (id: string) => call<RazorpaySubscription>('GET', path(id))

  const provider: SubscriptionsProvider = {
    async start(request) {
      const made = await call<RazorpaySubscription>('POST', '/v1/subscriptions', {
        plan_id: await planIdOf(request.plan),
        total_count: PERIODS[request.plan.every].cycles,
        quantity: request.quantity,
        ...(request.trialDays > 0 && {
          start_at: Math.floor(Date.now() / 1000) + request.trialDays * 24 * 3600,
        }),
        notes: {
          temenos_reference: request.reference,
          ...(request.trialDays > 0 && { temenos_trial: String(request.trialDays) }),
        },
      })
      if (!made.short_url) {
        throw new RazorpayError('Razorpay returned no subscription url', 502, undefined, true)
      }
      return { url: made.short_url }
    },

    async get(id) {
      const checkedAt = new Date().toISOString()
      let found: RazorpaySubscription
      try {
        found = await raw(id)
      } catch (error) {
        // an unknown id is a 400 "does not exist" (a 404 for a path that cannot exist)
        if (
          error instanceof RazorpayError &&
          (error.status === 404 ||
            (error.status === 400 && /exist|invalid|not be found/i.test(error.message)))
        ) {
          return null
        }
        throw error
      }
      return toSubscription(found, checkedAt)
    },

    async change(id, { plan, quantity }) {
      const body = {
        ...(plan && {
          plan_id: await planIdOf(plan),
          // counted in the new plan's periods: 118 months left must not become 118 years
          remaining_count: PERIODS[plan.every].cycles,
        }),
        ...(quantity !== undefined && { quantity }),
        schedule_change_at: 'now',
      }
      return ask(() => call('PATCH', path(id), body))
    },

    async cancel(id, { now }) {
      // before the first charge there is no period to wait for: Razorpay only cancels at once
      const waits = !now && !['created', 'authenticated'].includes((await raw(id)).status)
      const cancelled = await ask(() =>
        call('POST', `${path(id)}/cancel`, { cancel_at_cycle_end: waits }),
      )
      if (!waits || cancelled.state === 'ended') return cancelled
      // Razorpay sends no webhook until the period ends, so listeners hear it from here
      const waiting = { ...cancelled, cancelsAt: cancelled.periodEnd }
      if (waiting.reference) emit(SubscriptionChanged, waiting)
      return waiting
    },

    async uncancel() {
      throw new RazorpayError(
        'Razorpay cannot take back a cancellation. Start a new subscription when this one ends.',
        400,
        undefined,
        false,
      )
    },

    async manage(id) {
      const { short_url } = await raw(id)
      if (!short_url) {
        throw new RazorpayError('Razorpay returned no subscription url', 502, undefined, true)
      }
      return { url: short_url }
    },
  }

  /** Emits what a `subscription.*` webhook event means. */
  async function handle(
    type: string,
    id: string,
    payment?: { id: string; amount: number; currency: string },
  ): Promise<void> {
    // the event's copy may be old by now: ask for the subscription as it is
    const checkedAt = new Date().toISOString()
    const found = await raw(id)
    const subscription = await toSubscription(found, checkedAt)
    if (!subscription.reference) return // made elsewhere: not this app's
    const about = {
      subscriptionId: id,
      provider: 'razorpay',
      reference: subscription.reference,
      plan: subscription.plan,
    }
    emit(SubscriptionChanged, subscription)
    if (type === 'subscription.charged' && payment) {
      emit(SubscriptionPaid, {
        ...about,
        paymentId: payment.id,
        amount: payment.amount,
        currency: payment.currency.toUpperCase(),
        periodEnd: subscription.periodEnd,
      })
    }
    if (type === 'subscription.pending') {
      emit(SubscriptionPaymentFailed, {
        ...about,
        amount: subscription.amount * subscription.quantity,
        currency: subscription.currency,
        retryAt: iso(found.charge_at),
      })
    }
  }

  return { provider, handle }
}
