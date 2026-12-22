import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  createApp,
  definePlans,
  on,
  PaymentFailed,
  PaymentSucceeded,
  runWithContext,
  SubscriptionChanged,
  SubscriptionPaid,
  SubscriptionPaymentFailed,
  subscriptions,
} from 'temenos'
import { stripe } from '../src'

/**
 * A stand-in for the parts of Stripe Billing the plugin calls, written from its API reference and
 * the types of its SDK (no real account was used).
 */
let api: ReturnType<typeof Bun.serve>
type Row = Record<string, unknown>
const prices = new Map<string, Row>()
const products = new Set<string>()
const subs = new Map<string, Row>()
let requests: { method: string; path: string; form: Record<string, string> }[] = []
/** Set to answer the next price creation as if another instance made it a moment earlier. */
let raced = false
let declineChange = false

const SECRET = 'whsec_sub_secret'
const NOW = Math.floor(Date.now() / 1000)
const END = NOW + 30 * 24 * 3600
const iso = (seconds: number) => new Date(seconds * 1000).toISOString()

const fail = (status: number, code: string, text = code) =>
  Response.json({ error: { message: text, code } }, { status })

const addPrice = (form: Record<string, string>) => {
  const id = `price_${prices.size + 1}`
  prices.set(id, {
    id,
    lookup_key: form.lookup_key,
    currency: form.currency,
    unit_amount: Number(form.unit_amount),
    metadata: { temenos_plan: form['metadata[temenos_plan]'] },
  })
  return prices.get(id) as Row
}

beforeAll(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123'
  process.env.STRIPE_WEBHOOK_SECRET = SECRET
  api = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { method } = request
      const url = new URL(request.url)
      const form = Object.fromEntries(
        new URLSearchParams(method === 'POST' ? await request.text() : url.search),
      )
      const path = url.pathname
      requests.push({ method, path, form })
      if (path === '/v1/prices' && method === 'GET') {
        const data = [...prices.values()].filter((p) => p.lookup_key === form['lookup_keys[0]'])
        return Response.json({ object: 'list', data })
      }
      if (path === '/v1/prices') {
        if (raced) {
          raced = false
          addPrice(form)
          return fail(400, 'resource_already_exists', 'A price already uses that lookup key.')
        }
        return Response.json(addPrice(form))
      }
      if (path === '/v1/products') {
        if (products.has(form.id as string)) return fail(400, 'resource_already_exists')
        products.add(form.id as string)
        return Response.json({ id: form.id })
      }
      if (path === '/v1/checkout/sessions') {
        return Response.json({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' })
      }
      if (path === '/v1/billing_portal/sessions') {
        return Response.json({ url: `https://billing.stripe.test/${form.customer}` })
      }
      const sub = subs.get(path.replace('/v1/subscriptions/', ''))
      if (!sub) return fail(404, 'resource_missing', 'No such subscription')
      if (method === 'DELETE') sub.status = 'canceled'
      if (method === 'POST') {
        if (declineChange) return fail(402, 'card_declined', 'Your card was declined.')
        if (form.cancel_at_period_end)
          sub.cancel_at_period_end = form.cancel_at_period_end === 'true'
        if (form.cancel_at === '') sub.cancel_at = null
        const item = (sub.items as { data: Row[] }).data[0] as Row
        if (form['items[0][price]']) item.price = prices.get(form['items[0][price]'])
        if (form['items[0][quantity]']) item.quantity = Number(form['items[0][quantity]'])
      }
      return Response.json(sub)
    },
  })
})
afterAll(() => api.stop(true))

const plans = definePlans({
  branch: { name: 'Branch', price: { INR: 99_900, USD: 1_200 }, every: 'month', trialDays: 14 },
  city: { name: 'City', price: { USD: 3_000 }, every: 'quarter' },
})
const urls = {
  successUrl: 'https://library.example.com/ok',
  cancelUrl: 'https://library.example.com/no',
}

const addSub = (id: string, extra: Row = {}) => {
  subs.set(id, {
    id,
    status: 'active',
    customer: 'cus_1',
    metadata: { temenos_reference: 'library-1', temenos_plan: 'branch' },
    cancel_at: null,
    cancel_at_period_end: false,
    trial_end: null,
    items: {
      data: [
        {
          id: 'si_1',
          quantity: 2,
          current_period_end: END,
          price: {
            id: 'price_x',
            currency: 'usd',
            unit_amount: 1200,
            metadata: { temenos_plan: 'branch' },
          },
        },
      ],
    },
    ...extra,
  })
}

let heard: { name: string; data: Row }[] = []
const build = () => {
  const app = createApp({ logger: { level: 'silent' } }).use(
    stripe({ apiBase: `http://localhost:${api.port}` }),
  )
  for (const event of [
    SubscriptionChanged,
    SubscriptionPaid,
    SubscriptionPaymentFailed,
    PaymentSucceeded,
    PaymentFailed,
  ]) {
    app.use(
      on(
        event as typeof SubscriptionChanged,
        (data) => void heard.push({ name: event.name, data }),
        {
          name: `heard-${event.name}`,
        },
      ),
    )
  }
  return app
}
let app: ReturnType<typeof build>
beforeEach(() => {
  requests = []
  heard = []
  prices.clear()
  products.clear()
  subs.clear()
  raced = declineChange = false
  app = build()
})
const run = <T>(fn: () => Promise<T>) => runWithContext(app, fn)

let counter = 0
const hook = async (type: string, object: object, expected = 1) => {
  const body = JSON.stringify({ id: `evt_sub_${++counter}`, type, data: { object } })
  const time = Math.floor(Date.now() / 1000)
  const v1 = createHmac('sha256', SECRET).update(`${time}.${body}`).digest('hex')
  const response = await app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${v1}` },
      body,
    }),
  )
  for (let i = 0; i < 100 && heard.length < expected; i++) await Bun.sleep(5)
  if (expected === 0) await Bun.sleep(30)
  return response.status
}

describe('starting a subscription on Stripe', () => {
  it('makes the product and price once, then a subscription checkout with the trial', async () => {
    const start = () =>
      subscriptions.start({
        plan: plans.branch,
        currency: 'USD',
        quantity: 2,
        reference: 'library-1',
        customerEmail: 'ada@example.com',
        ...urls,
      })
    expect(await run(start)).toEqual({ url: 'https://checkout.stripe.test/cs_1' })
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v1/prices',
      'POST /v1/products',
      'POST /v1/prices',
      'POST /v1/checkout/sessions',
    ])
    expect(requests[2]?.form).toEqual({
      product: 'temenos_branch',
      currency: 'usd',
      unit_amount: '1200',
      'recurring[interval]': 'month',
      'recurring[interval_count]': '1',
      lookup_key: 'temenos:branch:USD:1200:month',
      'metadata[temenos_plan]': 'branch',
    })
    expect(requests[3]?.form).toEqual({
      mode: 'subscription',
      'line_items[0][price]': 'price_1',
      'line_items[0][quantity]': '2',
      'subscription_data[metadata][temenos_reference]': 'library-1',
      'subscription_data[metadata][temenos_plan]': 'branch',
      'subscription_data[trial_period_days]': '14',
      success_url: urls.successUrl,
      cancel_url: urls.cancelUrl,
      client_reference_id: 'library-1',
      customer_email: 'ada@example.com',
    })
    requests = []
    await run(start)
    expect(requests.map((r) => r.path)).toEqual(['/v1/checkout/sessions'])
  })

  it('a second currency is a second price of the same product; a quarter is three months', async () => {
    await run(async () => {
      await subscriptions.start({ plan: plans.branch, currency: 'USD', reference: 'a', ...urls })
      await subscriptions.start({ plan: plans.branch, currency: 'INR', reference: 'a', ...urls })
      await subscriptions.start({ plan: plans.city, reference: 'a', ...urls })
    })
    expect([...prices.values()].map((p) => p.currency)).toEqual(['usd', 'inr', 'usd'])
    expect([...products]).toEqual(['temenos_branch', 'temenos_city'])
    const quarter = requests.findLast((r) => r.path === '/v1/prices' && r.method === 'POST')
    expect(quarter?.form).toMatchObject({
      'recurring[interval]': 'month',
      'recurring[interval_count]': '3',
    })
  })

  it('uses the price another instance made at the same moment', async () => {
    raced = true
    await run(() => subscriptions.start({ plan: plans.city, reference: 'a', ...urls }))
    expect(requests.at(-1)?.form).toMatchObject({ 'line_items[0][price]': 'price_1' })
    expect(prices.size).toBe(1)
  })

  it('no trial sends none; a known customer is reused instead of the email', async () => {
    await run(() =>
      subscriptions.start({
        plan: plans.branch,
        currency: 'USD',
        trialDays: 0,
        reference: 'a',
        customerEmail: 'ada@example.com',
        customerId: 'cus_9',
        ...urls,
      }),
    )
    const { form } = requests.at(-1) as (typeof requests)[0]
    expect(form.customer).toBe('cus_9')
    expect(Object.keys(form)).not.toContain('customer_email')
    expect(Object.keys(form)).not.toContain('subscription_data[trial_period_days]')
  })
})

describe('an existing subscription on Stripe', () => {
  it('get() reads it, and an unknown id is null', async () => {
    addSub('sub_1')
    const found = await run(() => subscriptions.get('sub_1'))
    expect(found).toEqual({
      id: 'sub_1',
      provider: 'stripe',
      reference: 'library-1',
      plan: 'branch',
      quantity: 2,
      state: 'active',
      access: true,
      amount: 1200,
      currency: 'USD',
      periodEnd: iso(END),
      trialEnd: null,
      cancelsAt: null,
      customerId: 'cus_1',
      checkedAt: expect.any(String),
    })
    expect(await run(() => subscriptions.get('sub_nope'))).toBeNull()
  })

  it.each([
    ['incomplete', 'pending', false],
    ['trialing', 'trialing', true],
    ['past_due', 'past_due', true],
    ['unpaid', 'unpaid', false],
    ['paused', 'paused', false],
    ['canceled', 'ended', false],
    ['incomplete_expired', 'ended', false],
    ['something_new', 'pending', false],
  ])('status %s is %s, access %p', async (status, state, access) => {
    addSub('sub_1', { status })
    expect(await run(() => subscriptions.get('sub_1'))).toMatchObject({ state, access })
  })

  it('reads the period where API versions before 2025-03-31 had it', async () => {
    addSub('sub_1', { current_period_end: END })
    const items = (subs.get('sub_1') as Row).items as { data: Row[] }
    delete items.data[0]?.current_period_end
    expect(await run(() => subscriptions.get('sub_1'))).toMatchObject({ periodEnd: iso(END) })
  })

  it('change() moves to the plan in the same currency and charges the difference now', async () => {
    addSub('sub_1')
    const changed = await run(() => subscriptions.change('sub_1', { plan: plans.city }))
    expect(changed).toMatchObject({ plan: 'city', quantity: 2, amount: 3000 })
    expect(requests.at(-1)?.form).toEqual({
      'items[0][id]': 'si_1',
      'items[0][price]': 'price_1',
      'items[0][quantity]': '2',
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
      'metadata[temenos_plan]': 'city',
    })
  })

  it('a declined change is a StripeError', async () => {
    addSub('sub_1')
    declineChange = true
    await expect(run(() => subscriptions.change('sub_1', { quantity: 5 }))).rejects.toMatchObject({
      status: 402,
      code: 'card_declined',
    })
  })

  it('cancel() ends it with the period, uncancel() takes that back, now: true ends it', async () => {
    addSub('sub_1')
    await run(async () => {
      expect(await subscriptions.cancel('sub_1')).toMatchObject({
        state: 'active',
        cancelsAt: iso(END),
      })
      expect(await subscriptions.uncancel('sub_1')).toMatchObject({ cancelsAt: null })
      ;(subs.get('sub_1') as Row).cancel_at = END - 60 // as the customer portal may do
      expect(await subscriptions.uncancel('sub_1')).toMatchObject({ cancelsAt: null })
      expect(await subscriptions.cancel('sub_1', { now: true })).toMatchObject({
        state: 'ended',
        access: false,
        cancelsAt: null,
      })
    })
  })

  it('manage() opens the customer portal', async () => {
    addSub('sub_1')
    const page = await run(() =>
      subscriptions.manage('sub_1', { returnUrl: 'https://library.example.com/billing' }),
    )
    expect(page).toEqual({ url: 'https://billing.stripe.test/cus_1' })
    expect(requests.at(-1)?.form.return_url).toBe('https://library.example.com/billing')
  })
})

describe('what Stripe tells the webhook about subscriptions', () => {
  it('a subscription event emits the subscription as it is now, not the copy in the event', async () => {
    addSub('sub_1', { status: 'past_due' })
    expect(await hook('customer.subscription.updated', { id: 'sub_1', status: 'active' })).toBe(201)
    expect(heard).toMatchObject([
      { name: 'subscription.changed', data: { id: 'sub_1', state: 'past_due' } },
    ])
  })

  it.each([
    ['now', { parent: { subscription_details: { subscription: 'sub_1' } } }],
    ['before 2025-03-31', { subscription: 'sub_1' }],
  ])('invoice.paid emits SubscriptionPaid (invoice shape %s)', async (_, link) => {
    addSub('sub_1')
    await hook('invoice.paid', { id: 'in_1', amount_paid: 2400, currency: 'usd', ...link })
    expect(heard).toEqual([
      {
        name: 'subscription.paid',
        data: {
          subscriptionId: 'sub_1',
          provider: 'stripe',
          reference: 'library-1',
          plan: 'branch',
          paymentId: 'in_1',
          amount: 2400,
          currency: 'USD',
          periodEnd: iso(END),
        },
      },
    ])
  })

  it('invoice.payment_failed says when it is tried again', async () => {
    addSub('sub_1', { status: 'past_due' })
    const invoice = { id: 'in_2', amount_due: 2400, currency: 'usd', subscription: 'sub_1' }
    await hook('invoice.payment_failed', { ...invoice, next_payment_attempt: END })
    await hook('invoice.payment_failed', { ...invoice, next_payment_attempt: null }, 2)
    expect(heard.map((h) => h.data)).toMatchObject([
      { amount: 2400, retryAt: iso(END) },
      { retryAt: null },
    ])
  })

  it('says nothing about trial invoices, first payments still open, other invoices and other apps', async () => {
    addSub('sub_1')
    addSub('sub_open', { status: 'incomplete' })
    addSub('sub_other', { metadata: {} })
    const invoice = { id: 'in_3', amount_paid: 0, amount_due: 5, currency: 'usd' }
    await hook('invoice.paid', { ...invoice, subscription: 'sub_1' }, 0)
    await hook('invoice.payment_failed', { ...invoice, subscription: 'sub_open' }, 0)
    await hook('invoice.paid', { ...invoice, amount_paid: 5 }, 0)
    await hook('invoice.paid', { ...invoice, amount_paid: 5, subscription: 'sub_other' }, 0)
    expect(await hook('customer.subscription.updated', { id: 'sub_other' }, 0)).toBe(201)
    expect(heard).toEqual([])
  })

  it('a subscription checkout is not also a one-time payment', async () => {
    const session = { id: 'cs_1', mode: 'subscription', payment_status: 'paid', amount_total: 5 }
    await hook('checkout.session.completed', session, 0)
    await hook('checkout.session.expired', session, 0)
    expect(heard).toEqual([])
  })
})
