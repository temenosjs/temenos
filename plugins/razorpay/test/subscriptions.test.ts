import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  createApp,
  definePlans,
  on,
  runWithContext,
  SubscriptionChanged,
  SubscriptionPaid,
  SubscriptionPaymentFailed,
  subscriptions,
} from 'temenos'
import { razorpay } from '../src'

/**
 * A stand-in for the parts of Razorpay Subscriptions the plugin calls, written from its API
 * reference and the types of its SDK (no real account was used).
 */
let api: ReturnType<typeof Bun.serve>
type Row = Record<string, unknown>
let plansThere: Row[] = []
const subs = new Map<string, Row>()
let requests: { method: string; path: string; body: Row }[] = []

const SECRET = 'rzp-sub-secret'
const NOW = Math.floor(Date.now() / 1000)
const END = NOW + 30 * 24 * 3600
const iso = (seconds: number) => new Date(seconds * 1000).toISOString()
const fail = (description: string) =>
  Response.json({ error: { code: 'BAD_REQUEST_ERROR', description } }, { status: 400 })

beforeAll(() => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_id'
  process.env.RAZORPAY_KEY_SECRET = 'rzp_secret'
  process.env.RAZORPAY_WEBHOOK_SECRET = SECRET
  api = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { method } = request
      const url = new URL(request.url)
      const text = method === 'GET' ? '' : await request.text()
      const body = (text ? JSON.parse(text) : {}) as Row
      const path = url.pathname
      requests.push({ method, path: path + url.search, body })
      if (path === '/v1/plans' && method === 'GET') {
        const skip = Number(url.searchParams.get('skip'))
        const count = Number(url.searchParams.get('count'))
        return Response.json({ entity: 'collection', items: plansThere.slice(skip, skip + count) })
      }
      if (path === '/v1/plans') {
        const plan = { id: `plan_${plansThere.length + 1}`, ...body }
        plansThere.push(plan)
        return Response.json(plan)
      }
      if (path.startsWith('/v1/plans/')) {
        return Response.json(plansThere.find((p) => p.id === path.slice(10)))
      }
      if (path === '/v1/subscriptions') {
        return Response.json({
          id: 'sub_new',
          status: 'created',
          short_url: 'https://rzp.io/i/new',
          ...body,
        })
      }
      const [, id = '', action] = path.match(/^\/v1\/subscriptions\/([^/]+)(?:\/(.+))?$/) ?? []
      const sub = subs.get(id)
      if (!sub) return fail('The id provided is invalid or could not be found.')
      if (method === 'PATCH')
        Object.assign(sub, {
          plan_id: body.plan_id ?? sub.plan_id,
          quantity: body.quantity ?? sub.quantity,
        })
      if (action === 'cancel') {
        if (body.cancel_at_cycle_end && sub.status === 'authenticated')
          return fail('Subscription cannot be cancelled since no billing cycle is going on')
        if (!body.cancel_at_cycle_end) sub.status = 'cancelled'
      }
      return Response.json(sub)
    },
  })
})
afterAll(() => api.stop(true))

const plans = definePlans({
  branch: { name: 'Branch', price: { INR: 99_900 }, every: 'month', trialDays: 14 },
  city: { name: 'City', price: { INR: 999_900 }, every: 'year' },
  term: { name: 'Term', price: { INR: 250_000 }, every: 'quarter' },
})
const urls = {
  successUrl: 'https://library.example.com/ok',
  cancelUrl: 'https://library.example.com/no',
}

const addSub = (id: string, extra: Row = {}) => {
  plansThere = [
    {
      id: 'plan_1',
      item: { amount: 99_900, currency: 'INR' },
      notes: { temenos_plan: 'branch', temenos_key: 'temenos:branch:INR:99900:month' },
    },
  ]
  subs.set(id, {
    id,
    plan_id: 'plan_1',
    status: 'active',
    quantity: 2,
    customer_id: 'cust_1',
    current_end: END,
    charge_at: END,
    start_at: null,
    short_url: `https://rzp.io/i/${id}`,
    notes: { temenos_reference: 'library-1' },
    ...extra,
  })
}

let heard: { name: string; data: Row }[] = []
const build = () => {
  const app = createApp({ logger: { level: 'silent' } }).use(
    razorpay({ apiBase: `http://localhost:${api.port}` }),
  )
  for (const event of [SubscriptionChanged, SubscriptionPaid, SubscriptionPaymentFailed]) {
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
  plansThere = []
  subs.clear()
  app = build()
})
const run = <T>(fn: () => Promise<T>) => runWithContext(app, fn)
const settle = async (count: number) => {
  for (let i = 0; i < 100 && heard.length < count; i++) await Bun.sleep(5)
  if (count === 0) await Bun.sleep(30)
}

let counter = 0
const hook = async (event: string, id: string, expected: number, payment?: Row) => {
  const body = JSON.stringify({
    entity: 'event',
    event,
    payload: { subscription: { entity: { id } }, ...(payment && { payment: { entity: payment } }) },
  })
  const response = await app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': createHmac('sha256', SECRET).update(body).digest('hex'),
        'x-razorpay-event-id': `evt-sub-${++counter}`,
      },
      body,
    }),
  )
  await settle(expected)
  return response.status
}

describe('starting a subscription on Razorpay', () => {
  it('makes the plan once, then a subscription whose first charge waits for the trial', async () => {
    const start = () =>
      subscriptions.start({ plan: plans.branch, quantity: 2, reference: 'library-1', ...urls })
    expect(await run(start)).toEqual({ url: 'https://rzp.io/i/new' })
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v1/plans?count=100&skip=0',
      'POST /v1/plans',
      'POST /v1/subscriptions',
    ])
    expect(requests[1]?.body).toEqual({
      period: 'monthly',
      interval: 1,
      item: { name: 'Branch', amount: 99_900, currency: 'INR' },
      notes: { temenos_plan: 'branch', temenos_key: 'temenos:branch:INR:99900:month' },
    })
    const sent = requests[2]?.body as Row
    expect(sent).toEqual({
      plan_id: 'plan_1',
      total_count: 120,
      quantity: 2,
      start_at: expect.any(Number),
      notes: { temenos_reference: 'library-1', temenos_trial: '14' },
    })
    expect(Math.abs((sent.start_at as number) - (Date.now() / 1000 + 14 * 86_400))).toBeLessThan(5)
    requests = []
    await run(start)
    expect(requests.map((r) => r.path)).toEqual(['/v1/subscriptions'])
  })

  it('finds a plan made before, past the first page', async () => {
    plansThere = Array.from({ length: 130 }, (_, i) => ({ id: `plan_${i}`, notes: [] }))
    ;(plansThere[120] as Row).notes = { temenos_key: 'temenos:city:INR:999900:year' }
    await run(() => subscriptions.start({ plan: plans.city, reference: 'a', ...urls }))
    expect(requests.at(-1)?.body).toEqual({
      plan_id: 'plan_120',
      total_count: 10,
      quantity: 1,
      notes: { temenos_reference: 'a' },
    })
    expect(plansThere).toHaveLength(130)
  })

  it('a quarter is three months, for ten years', async () => {
    await run(() => subscriptions.start({ plan: plans.term, reference: 'a', ...urls }))
    expect(requests[1]?.body).toMatchObject({ period: 'monthly', interval: 3 })
    expect(requests[2]?.body).toMatchObject({ total_count: 40 })
  })
})

describe('an existing subscription on Razorpay', () => {
  it('get() reads it with its plan, and an unknown id is null', async () => {
    addSub('sub_1')
    expect(await run(() => subscriptions.get('sub_1'))).toEqual({
      id: 'sub_1',
      provider: 'razorpay',
      reference: 'library-1',
      plan: 'branch',
      quantity: 2,
      state: 'active',
      access: true,
      amount: 99_900,
      currency: 'INR',
      periodEnd: iso(END),
      trialEnd: null,
      cancelsAt: null,
      customerId: 'cust_1',
      checkedAt: expect.any(String),
    })
    expect(await run(() => subscriptions.get('sub_nope'))).toBeNull()
  })

  it.each([
    ['created', 'pending', false],
    ['authenticated', 'pending', false],
    ['pending', 'past_due', true],
    ['halted', 'unpaid', false],
    ['paused', 'paused', false],
    ['cancelled', 'ended', false],
    ['completed', 'ended', false],
    ['expired', 'ended', false],
  ])('status %s is %s, access %p', async (status, state, access) => {
    addSub('sub_1', { status })
    expect(await run(() => subscriptions.get('sub_1'))).toMatchObject({ state, access })
  })

  it('authenticated with a trial is trialing until the first charge', async () => {
    addSub('sub_1', {
      status: 'authenticated',
      current_end: null,
      start_at: END,
      notes: { temenos_reference: 'library-1', temenos_trial: '14' },
    })
    expect(await run(() => subscriptions.get('sub_1'))).toMatchObject({
      state: 'trialing',
      access: true,
      trialEnd: iso(END),
      periodEnd: iso(END),
    })
  })

  it('change() sends the new plan with its own number of charges', async () => {
    addSub('sub_1')
    const changed = await run(() => subscriptions.change('sub_1', { plan: plans.city }))
    expect(changed).toMatchObject({ plan: 'city', amount: 999_900, quantity: 2 })
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      plan_id: 'plan_2',
      remaining_count: 10,
      schedule_change_at: 'now',
    })
    await run(() => subscriptions.change('sub_1', { quantity: 5 }))
    expect(requests.findLast((r) => r.method === 'PATCH')?.body).toEqual({
      quantity: 5,
      schedule_change_at: 'now',
    })
  })

  it('cancel() waits for the period and tells the listeners, which Razorpay does not', async () => {
    addSub('sub_1')
    const cancelled = await run(() => subscriptions.cancel('sub_1'))
    expect(cancelled).toMatchObject({ state: 'active', access: true, cancelsAt: iso(END) })
    expect(requests.find((r) => r.path.endsWith('/cancel'))?.body).toEqual({
      cancel_at_cycle_end: true,
    })
    await settle(1)
    expect(heard).toMatchObject([{ name: 'subscription.changed', data: { cancelsAt: iso(END) } }])
  })

  it('cancel() during the trial, or with now: true, ends it at once', async () => {
    addSub('sub_trial', { status: 'authenticated' })
    addSub('sub_1')
    await run(async () => {
      expect(await subscriptions.cancel('sub_trial')).toMatchObject({ state: 'ended' })
      expect(await subscriptions.cancel('sub_1', { now: true })).toMatchObject({ state: 'ended' })
    })
    await settle(0)
    expect(heard).toEqual([]) // Razorpay's own subscription.cancelled webhook tells them
  })

  it('uncancel() says Razorpay cannot, and manage() is the page of the subscription', async () => {
    addSub('sub_1')
    await expect(run(() => subscriptions.uncancel('sub_1'))).rejects.toThrow('cannot take back')
    expect(
      await run(() => subscriptions.manage('sub_1', { returnUrl: 'https://library.example.com' })),
    ).toEqual({ url: 'https://rzp.io/i/sub_1' })
  })
})

describe('what Razorpay tells the webhook about subscriptions', () => {
  it('subscription.charged emits the subscription as it is now and what was paid', async () => {
    addSub('sub_1')
    const payment = { id: 'pay_1', amount: 199_800, currency: 'INR' }
    expect(await hook('subscription.charged', 'sub_1', 2, payment)).toBe(201)
    expect(heard).toHaveLength(2)
    expect(heard.find((h) => h.name === 'subscription.changed')?.data).toMatchObject({
      state: 'active',
      periodEnd: iso(END),
    })
    expect(heard.find((h) => h.name === 'subscription.paid')?.data).toEqual({
      subscriptionId: 'sub_1',
      provider: 'razorpay',
      reference: 'library-1',
      plan: 'branch',
      paymentId: 'pay_1',
      amount: 199_800,
      currency: 'INR',
      periodEnd: iso(END),
    })
  })

  it('subscription.pending is a declined renewal, with the next try', async () => {
    addSub('sub_1', { status: 'pending' })
    await hook('subscription.pending', 'sub_1', 2)
    expect(heard.find((h) => h.name === 'subscription.payment.failed')?.data).toMatchObject({
      amount: 199_800,
      retryAt: iso(END),
    })
  })

  it('subscription.halted takes the access away', async () => {
    addSub('sub_1', { status: 'halted' })
    await hook('subscription.halted', 'sub_1', 1)
    expect(heard).toMatchObject([{ data: { state: 'unpaid', access: false } }])
  })

  it('a subscription made elsewhere is acknowledged and ignored', async () => {
    addSub('sub_1', { notes: [] })
    expect(await hook('subscription.charged', 'sub_1', 0)).toBe(201)
    expect(heard).toEqual([])
  })
})
