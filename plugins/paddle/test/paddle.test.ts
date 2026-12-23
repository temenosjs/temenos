import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  createApp,
  definePlans,
  on,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  payments,
  routes,
  SubscriptionChanged,
  SubscriptionPaid,
  SubscriptionPaymentFailed,
  subscriptions,
} from 'temenos'
import { PaddleError, paddle } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

/** A stand-in for Paddle's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const requests: { method: string; path: string; headers: Headers; body: Json }[] = []
const SECRET = 'pdl_ntfset_test'
const transactions = new Map<string, Json>()
const subs = new Map<string, Json>()
const customers = new Map<string, string>()
const plans = definePlans({
  reader: { name: 'Reader', price: { USD: 1_200 }, every: 'month' },
  city: { name: 'City', price: { USD: 12_000 }, every: 'year' },
})

function answer(method: string, path: string, body: Json, url: URL, headers: Headers): Response {
  if (
    headers.get('authorization') !== 'Bearer pdl_sdbx_apikey_1' ||
    headers.get('paddle-version') !== '1'
  )
    return Response.json(
      { error: { code: 'authentication_malformed', detail: 'Bad key' } },
      { status: 403 },
    )
  const ok = (data: Json) => Response.json({ data, meta: { request_id: 'r' } })
  const [, kind, id, more] = path.split('/')
  if (kind === 'customers' && more === 'portal-sessions')
    return ok({ urls: { general: { overview: `https://customer-portal.paddle.com/${id}` } } })
  if (kind === 'customers' && method === 'GET') {
    const found = customers.get(url.searchParams.get('email') ?? '')
    return ok(found ? [{ id: found }] : [])
  }
  if (kind === 'customers') {
    customers.set(body.email, `ctm_${customers.size + 1}`)
    return ok({ id: customers.get(body.email) })
  }
  if (kind === 'transactions' && method === 'POST') {
    const made = {
      ...body,
      id: `txn_${transactions.size + 1}`,
      status: 'ready',
      origin: 'api',
      subscription_id: null,
      checkout: {
        url: `${body.checkout?.url ?? 'https://api.example.com/payments/checkout'}?_ptxn=txn_${transactions.size + 1}`,
      },
      details: {
        totals: {
          total: body.items[0].price.unit_price.amount,
          grand_total: body.items[0].price.unit_price.amount,
        },
        line_items: [{ id: 'txnitm_1' }],
      },
    }
    transactions.set(made.id, made)
    return ok(made)
  }
  const missing = () =>
    Response.json({ error: { code: 'not_found', detail: 'Entity not found' } }, { status: 404 })
  if (kind === 'transactions')
    return transactions.has(id ?? '') ? ok(transactions.get(id ?? '')) : missing()
  if (kind === 'adjustments') {
    const total =
      body.items?.[0].amount ?? transactions.get(body.transaction_id).details.totals.total
    return ok({
      ...body,
      id: 'adj_1',
      status: 'pending_approval',
      currency_code: 'USD',
      totals: { total },
    })
  }
  const sub = subs.get(id ?? '')
  if (!sub) return missing()
  if (more === 'cancel') {
    if (body.effective_from === 'immediately') sub.status = 'canceled'
    else sub.scheduled_change = { action: 'cancel', effective_at: '2027-01-23T00:00:00Z' }
  } else if (method === 'PATCH') {
    if ('scheduled_change' in body) sub.scheduled_change = body.scheduled_change
    if (body.items) {
      const [item] = body.items
      sub.items = [
        { ...sub.items[0], quantity: item.quantity, price: item.price ?? sub.items[0].price },
      ]
    }
  }
  return ok(sub)
}

beforeAll(async () => {
  process.env.PADDLE_API_KEY = 'pdl_sdbx_apikey_1'
  process.env.PADDLE_CLIENT_TOKEN = 'test_client'
  process.env.PADDLE_WEBHOOK_SECRET = SECRET
  api = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const json = request.headers.get('content-type')?.includes('json')
      const body = text && json ? JSON.parse(text) : text
      requests.push({
        method: request.method,
        path: url.pathname + url.search,
        headers: request.headers,
        body,
      })
      return answer(request.method, url.pathname, body, url, request.headers)
    },
  })
})
afterAll(() => {
  api.stop(true)
})
beforeEach(() => {
  requests.length = 0
  heard.length = 0
})

const heard: { name: string; data: Json }[] = []
const build = (extra: Parameters<typeof paddle>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(paddle({ apiBase: `http://localhost:${api.port}`, ...extra }))
    .use(
      on(PaymentSucceeded, (data) => void heard.push({ name: 'succeeded', data }), { name: 'a' }),
    )
    .use(on(PaymentFailed, (data) => void heard.push({ name: 'failed', data }), { name: 'b' }))
    .use(on(PaymentRefunded, (data) => void heard.push({ name: 'refunded', data }), { name: 'c' }))
    .use(
      on(SubscriptionChanged, (data) => void heard.push({ name: 'changed', data }), { name: 'd' }),
    )
    .use(on(SubscriptionPaid, (data) => void heard.push({ name: 'paid', data }), { name: 'e' }))
    .use(
      on(SubscriptionPaymentFailed, (data) => void heard.push({ name: 'declined', data }), {
        name: 'f',
      }),
    )
    .use(
      routes('/fines', { public: true })
        .post('/pay', ({ body }) => payments.checkout({ ...REQUEST, ...(body as object) }))
        .get('/status/:id', async ({ params }) => ({ payment: await payments.get(params.id) }))
        .post('/refund/:id', async ({ params, query }) => {
          try {
            return await payments.refund(
              params.id,
              query.amount ? { amount: Number(query.amount) } : {},
            )
          } catch (error) {
            if (!(error instanceof PaddleError)) throw error
            const { message, status, code, retryable } = error
            return { error: { message, status, code, retryable } }
          }
        })
        .post('/subscribe', ({ body }) =>
          subscriptions.start({
            plan: plans.reader,
            quantity: 2,
            reference: 'member-1',
            customerId: 'ctm_9',
            successUrl: 'https://library.example.com/membership?done',
            cancelUrl: 'https://library.example.com/membership',
            ...(body as object),
          }),
        )
        .post('/sub/:act/:id', async ({ params: { act, id } }) => {
          const acts: Record<string, () => Promise<unknown>> = {
            get: () => subscriptions.get(id),
            change: () => subscriptions.change(id, { plan: plans.city }),
            seats: () => subscriptions.change(id, { quantity: 5 }),
            cancel: () => subscriptions.cancel(id),
            end: () => subscriptions.cancel(id, { now: true }),
            uncancel: () => subscriptions.uncancel(id),
            manage: () =>
              subscriptions.manage(id, { returnUrl: 'https://library.example.com/membership' }),
          }
          return { subscription: await acts[act]?.() }
        }),
    )
type App = ReturnType<typeof build>

const REQUEST = {
  amount: 25_050,
  currency: 'USD',
  reference: 'fine-7',
  description: 'Late fee for Dune',
  customerEmail: 'ada@example.com',
  successUrl: 'https://library.example.com/paid',
  cancelUrl: 'https://library.example.com/fines',
}

const post = async (app: App, path: string, body: object = {}): Promise<Json> =>
  (
    await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  ).json()
const status = async (app: App, id: string): Promise<Json> =>
  ((await (await app.handle(new Request(`http://localhost/fines/status/${id}`))).json()) as Json)
    .payment

const deliver = (app: App, event_type: string, data: object, secret = SECRET) => {
  const body = JSON.stringify({ event_id: `evt_${++counter}`, event_type, data })
  const at = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', secret).update(`${at}:${body}`).digest('hex')
  return app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'paddle-signature': `ts=${at};h1=${signature}`,
      },
      body,
    }),
  )
}
let counter = 0
const ABOUT = { reference: 'fine-7', amount: 25_050, currency: 'USD', provider: 'paddle' }

describe('paddle: payments', () => {
  it('starts a checkout with a price of its own, tax included, for the customer with that address', async () => {
    const app = build()
    const made = await post(app, '/fines/pay')
    expect(made).toEqual({
      id: made.id,
      url: `https://api.example.com/payments/checkout?_ptxn=${made.id}`,
    })
    const sent = requests.find((r) => r.path === '/transactions')?.body
    expect(sent).toEqual({
      items: [
        {
          quantity: 1,
          price: {
            description: 'Late fee for Dune',
            name: 'Late fee for Dune',
            unit_price: { amount: '25050', currency_code: 'USD' },
            tax_mode: 'internal',
            quantity: { minimum: 1, maximum: 1 },
            product: { name: 'Late fee for Dune', tax_category: 'standard' },
          },
        },
      ],
      currency_code: 'USD',
      customer_id: 'ctm_1',
      custom_data: {
        temenos_reference: 'fine-7',
        temenos_success_url: 'https://library.example.com/paid',
        temenos_cancel_url: 'https://library.example.com/fines',
      },
    })
    await post(app, '/fines/pay')
    expect(customers.size).toBe(1) // found, not made again
  })

  it('takes the tax settings and a page of your own', async () => {
    const page = 'https://library.example.com/pay'
    const app = build({ taxCategory: 'saas', taxMode: 'external', checkoutPage: page })
    const made = await post(app, '/fines/pay')
    expect(made.url).toStartWith(`${page}?_ptxn=`)
    const sent = requests.find((r) => r.path === '/transactions')?.body
    expect(sent.items[0].price).toMatchObject({
      tax_mode: 'external',
      product: { tax_category: 'saas' },
    })
  })

  it('serves the page that opens the checkout', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const open = (query: string) =>
      app.handle(new Request(`http://localhost/payments/checkout?_ptxn=${query}`))
    const res = await open(id)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    const nonce = html.match(/<script nonce="([^"]+)" src="https:\/\/cdn.paddle.com/)?.[1]
    expect(res.headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`)
    expect(html).toContain(`"transactionId":"${id}"`)
    expect(html).toContain('"clientToken":"test_client","sandbox":true')
    expect(html).toContain('"successUrl":"https://library.example.com/paid"')
    expect(html).not.toContain('pdl_sdbx')
    // a script in an address cannot end ours
    transactions.get(id).custom_data.temenos_cancel_url = 'https://x.example/</script><b>'
    expect(await (await open(id)).text()).not.toContain('</script><b>')
    expect((await open('%3Cscript%3E')).status).toBe(400)
    transactions.get(id).status = 'completed'
    const back = await open(id)
    expect([back.status, back.headers.get('location')]).toEqual([
      303,
      'https://library.example.com/paid',
    ])
  })

  it('get: every state, and null for an unknown one', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const { provider: _, ...about } = ABOUT
    for (const [theirs, state] of [
      ['draft', 'pending'],
      ['ready', 'pending'],
      ['paid', 'paid'],
      ['completed', 'paid'],
      ['canceled', 'cancelled'],
    ]) {
      transactions.get(id).status = theirs
      expect(await status(app, id)).toEqual({ id, state, ...about })
    }
    expect(await status(app, 'txn_none')).toBeNull()
  })

  it('refunds all or a part, once Paddle has completed the payment', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await post(app, `/fines/refund/${id}`)).error).toMatchObject({ retryable: false })
    transactions.get(id).status = 'paid'
    expect((await post(app, `/fines/refund/${id}`)).error).toMatchObject({ retryable: true })
    transactions.get(id).status = 'completed'
    const refund = { id: 'adj_1', state: 'pending', currency: 'USD' }
    expect(await post(app, `/fines/refund/${id}`)).toEqual({ ...refund, amount: 25_050 })
    expect(requests.at(-1)?.body).toMatchObject({ action: 'refund', type: 'full' })
    expect(await post(app, `/fines/refund/${id}?amount=50`)).toEqual({ ...refund, amount: 50 })
    expect(requests.at(-1)?.body).toMatchObject({
      type: 'partial',
      items: [{ item_id: 'txnitm_1', type: 'partial', amount: '50' }],
    })
  })

  it('webhook: paid, cancelled, and a refund once it is approved', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const about = { paymentId: id, ...ABOUT }
    expect((await deliver(app, 'transaction.completed', transactions.get(id))).status).toBe(201)
    await deliver(app, 'transaction.canceled', transactions.get(id))
    const refund = {
      id: `adj_${id}`,
      action: 'refund',
      status: 'pending_approval',
      transaction_id: id,
      currency_code: 'USD',
      totals: { total: '50' },
    }
    await deliver(app, 'adjustment.created', refund)
    expect(heard).toEqual([
      { name: 'succeeded', data: about },
      { name: 'failed', data: { ...about, reason: 'cancelled' } },
    ])
    await deliver(app, 'adjustment.updated', { ...refund, status: 'approved' })
    await deliver(app, 'adjustment.updated', { ...refund, status: 'approved' })
    await deliver(app, 'adjustment.updated', { ...refund, action: 'credit', status: 'approved' })
    expect(heard.slice(2)).toEqual([{ name: 'refunded', data: { ...about, amount: 50 } }])
  })

  it('webhook: refuses a forged one and leaves payments made elsewhere alone', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const made = transactions.get(id)
    expect((await deliver(app, 'transaction.completed', made, 'other')).status).toBe(401)
    await deliver(app, 'transaction.completed', { ...made, custom_data: null })
    expect(heard).toEqual([])
  })
})

describe('paddle: subscriptions', () => {
  /** Someone subscribed: the subscription as Paddle would make it from the transaction. */
  const subscribed = async (app: App, state = 'active', trialDays = 0) => {
    const { url } = await post(app, '/fines/subscribe', { trialDays })
    const id = new URL(url).searchParams.get('_ptxn') ?? ''
    const transaction = transactions.get(id)
    const sub = {
      id: `sub_${id}`,
      status: state,
      customer_id: 'ctm_9',
      currency_code: 'USD',
      next_billed_at: '2027-01-23T00:00:00Z',
      current_billing_period: { ends_at: '2027-01-23T00:00:00Z' },
      scheduled_change: null,
      custom_data: transaction.custom_data,
      items: [
        {
          quantity: 2,
          trial_dates: trialDays ? { ends_at: '2027-01-06T00:00:00Z' } : null,
          price: { id: 'pri_1', ...transaction.items[0].price },
        },
      ],
    }
    subs.set(sub.id, sub)
    return { sub, transaction }
  }
  const whole = {
    provider: 'paddle',
    reference: 'member-1',
    plan: 'reader',
    quantity: 2,
    state: 'active',
    access: true,
    amount: 1_200,
    currency: 'USD',
    periodEnd: '2027-01-23T00:00:00Z',
    trialEnd: null,
    cancelsAt: null,
    customerId: 'ctm_9',
    checkedAt: expect.any(String),
  }

  it('starts one: the plan is a price of its own, so nothing has to exist at Paddle', async () => {
    const app = build({ taxCategory: 'saas' })
    const { url } = await post(app, '/fines/subscribe', { trialDays: 14 })
    expect(url).toContain('?_ptxn=txn_')
    const sent = requests.find((r) => r.path === '/transactions')?.body
    expect(sent.items).toEqual([
      {
        quantity: 2,
        price: {
          description: 'temenos plan reader',
          name: 'Reader',
          unit_price: { amount: '1200', currency_code: 'USD' },
          billing_cycle: { interval: 'month', frequency: 1 },
          trial_period: { interval: 'day', frequency: 14 },
          tax_mode: 'internal',
          quantity: { minimum: 1, maximum: 999_999_999 },
          custom_data: { temenos_plan: 'reader' },
          product: { name: 'Reader', tax_category: 'saas' },
        },
      },
    ])
    expect(sent.customer_id).toBe('ctm_9')
    expect(sent.custom_data).toMatchObject({
      temenos_reference: 'member-1',
      temenos_plan: 'reader',
    })
    await post(app, '/fines/subscribe')
    expect(requests.at(-1)?.body.items[0].price).not.toHaveProperty('trial_period')
  })

  it('get and every state', async () => {
    const app = build()
    const { sub } = await subscribed(app, 'trialing', 14)
    const get = async () => (await post(app, `/fines/sub/get/${sub.id}`)).subscription
    expect(await get()).toEqual({
      ...whole,
      id: sub.id,
      state: 'trialing',
      trialEnd: '2027-01-06T00:00:00Z',
    })
    for (const [theirs, state, access] of [
      ['past_due', 'past_due', true],
      ['paused', 'paused', false],
      ['canceled', 'ended', false],
      ['something_new', 'pending', false],
    ] as const) {
      sub.status = theirs
      expect(await get()).toMatchObject({ state, access })
    }
    expect((await post(app, '/fines/sub/get/sub_none')).subscription).toBeNull()
  })

  it('changes the plan and the quantity', async () => {
    const app = build()
    const { sub } = await subscribed(app)
    const changed = await post(app, `/fines/sub/change/${sub.id}`)
    expect(changed.subscription).toMatchObject({ plan: 'city', amount: 12_000, quantity: 2 })
    expect(requests.at(-1)?.body).toMatchObject({
      items: [{ quantity: 2, price: { billing_cycle: { interval: 'year', frequency: 1 } } }],
      proration_billing_mode: 'prorated_immediately',
      on_payment_failure: 'prevent_change',
    })
    ;(sub.items[0] as Json).price.id = 'pri_2'
    sub.status = 'trialing'
    const seats = await post(app, `/fines/sub/seats/${sub.id}`)
    expect(seats.subscription.quantity).toBe(5)
    expect(requests.at(-1)?.body).toMatchObject({
      items: [{ quantity: 5, price_id: 'pri_2' }],
      proration_billing_mode: 'do_not_bill',
    })
  })

  it('cancels, takes it back, ends at once, and opens the customer portal', async () => {
    const app = build()
    const { sub } = await subscribed(app)
    const act = async (what: string) =>
      (await post(app, `/fines/sub/${what}/${sub.id}`)).subscription
    expect(await act('cancel')).toMatchObject({
      state: 'active',
      cancelsAt: '2027-01-23T00:00:00Z',
    })
    expect(await act('uncancel')).toMatchObject({ state: 'active', cancelsAt: null })
    expect(requests.at(-1)).toMatchObject({ method: 'PATCH', body: { scheduled_change: null } })
    expect(await act('manage')).toEqual({ url: 'https://customer-portal.paddle.com/ctm_9' })
    expect(await act('end')).toMatchObject({ state: 'ended', access: false })
  })

  it('webhook: the whole subscription on every change, and each payment', async () => {
    const app = build()
    const { sub, transaction } = await subscribed(app)
    // the copy in the event is old: Paddle is asked
    expect((await deliver(app, 'subscription.updated', { ...sub, status: 'paused' })).status).toBe(
      201,
    )
    expect(heard).toEqual([{ name: 'changed', data: { ...whole, id: sub.id } }])
    heard.length = 0
    // the first payment is told before Paddle has made the subscription: it must come again
    expect((await deliver(app, 'transaction.completed', transaction)).status).toBe(500)
    transaction.subscription_id = sub.id
    const paid = {
      subscriptionId: sub.id,
      provider: 'paddle',
      reference: 'member-1',
      plan: 'reader',
      amount: 1_200,
      currency: 'USD',
    }
    await deliver(app, 'transaction.completed', transaction)
    expect(heard).toEqual([
      { name: 'paid', data: { ...paid, paymentId: transaction.id, periodEnd: whole.periodEnd } },
    ])
    heard.length = 0
    await deliver(app, 'transaction.payment_failed', transaction) // at the checkout: seen there
    await deliver(app, 'transaction.payment_failed', {
      ...transaction,
      origin: 'subscription_recurring',
    })
    expect(heard).toEqual([{ name: 'declined', data: { ...paid, retryAt: null } }])
    heard.length = 0
    // the start of a trial is a payment of nothing; a refund of a renewal is not one of a checkout
    transaction.details.totals.grand_total = '0'
    await deliver(app, 'transaction.completed', transaction)
    await deliver(app, 'transaction.canceled', transaction)
    await deliver(app, 'adjustment.created', {
      id: 'adj_9',
      action: 'refund',
      status: 'approved',
      transaction_id: transaction.id,
      currency_code: 'USD',
      totals: { total: '50' },
    })
    sub.custom_data = null
    await deliver(app, 'subscription.updated', sub)
    expect(heard).toEqual([])
  })
})
