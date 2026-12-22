import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  createApp,
  on,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  payments,
  routes,
} from 'temenos'
import { StripeError, stripe } from '../src'

/** A stand-in for Stripe's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const sessions = new Map<string, Record<string, unknown>>()
const requests: { method: string; path: string; auth: string | null; form: URLSearchParams }[] = []
const WEBHOOK_SECRET = 'whsec_test_secret'

beforeAll(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123'
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET
  api = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      const form = new URLSearchParams(
        request.method === 'POST' ? await request.text() : url.search,
      )
      requests.push({
        method: request.method,
        path: url.pathname,
        auth: request.headers.get('authorization'),
        form,
      })
      if (request.headers.get('authorization') !== 'Bearer sk_test_123') {
        return Response.json(
          { error: { type: 'invalid_request_error', message: 'Invalid API Key' } },
          { status: 401 },
        )
      }
      if (url.pathname === '/v1/checkout/sessions' && request.method === 'POST') {
        const id = `cs_test_${sessions.size + 1}`
        const created = {
          id,
          object: 'checkout.session',
          url: `https://checkout.stripe.test/c/pay/${id}`,
          status: 'open',
          payment_status: 'unpaid',
          amount_total: Number(form.get('line_items[0][price_data][unit_amount]')),
          currency: form.get('line_items[0][price_data][currency]'),
          client_reference_id: form.get('client_reference_id'),
          payment_intent: null,
        }
        sessions.set(id, created)
        return Response.json(created)
      }
      if (url.pathname === '/v1/checkout/sessions' && request.method === 'GET') {
        const intent = url.searchParams.get('payment_intent')
        const data = [...sessions.values()].filter((s) => s.payment_intent === intent)
        return Response.json({
          object: 'list',
          url: '/v1/checkout/sessions',
          has_more: false,
          data,
        })
      }
      const one = url.pathname.match(/^\/v1\/checkout\/sessions\/(.+)$/)
      if (one) {
        const found = sessions.get(one[1] as string)
        return found
          ? Response.json(found)
          : Response.json(
              {
                error: {
                  type: 'invalid_request_error',
                  code: 'resource_missing',
                  message: 'No such checkout.session',
                },
              },
              { status: 404 },
            )
      }
      if (url.pathname === '/v1/refunds') {
        const intent = form.get('payment_intent')
        const owner = [...sessions.values()].find((s) => s.payment_intent === intent)
        if (!owner)
          return Response.json(
            { error: { message: 'No such payment_intent', code: 'resource_missing' } },
            { status: 400 },
          )
        if (owner.refunded) {
          return Response.json(
            { error: { message: 'Charge already refunded', code: 'charge_already_refunded' } },
            { status: 400 },
          )
        }
        owner.refunded = true
        return Response.json({
          id: 're_1',
          object: 'refund',
          status: 'succeeded',
          amount: form.get('amount') ? Number(form.get('amount')) : owner.amount_total,
          currency: owner.currency,
          payment_intent: intent,
        })
      }
      return new Response('no', { status: 404 })
    },
  })
})
afterAll(() => api.stop(true))
beforeEach(() => {
  requests.length = 0
})

const row = (map: Map<string, Record<string, unknown>>, id: string) =>
  map.get(id) as Record<string, unknown>

const heard: { name: string; data: unknown }[] = []
const build = (extra: Parameters<typeof stripe>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(stripe({ apiBase: `http://localhost:${api.port}`, ...extra }))
    .use(
      on(PaymentSucceeded, (data) => void heard.push({ name: 'succeeded', data }), {
        name: 'heard-succeeded',
      }),
    )
    .use(
      on(PaymentFailed, (data) => void heard.push({ name: 'failed', data }), {
        name: 'heard-failed',
      }),
    )
    .use(
      on(PaymentRefunded, (data) => void heard.push({ name: 'refunded', data }), {
        name: 'heard-refunded',
      }),
    )
    .use(
      routes('/fines')
        .post(
          '/pay',
          async () => {
            const checkout = await payments.checkout({
              amount: 25_000,
              currency: 'INR',
              reference: 'fine-7',
              description: 'Late fee for Dune',
              customerEmail: 'ada@example.com',
              successUrl: 'https://library.example.com/paid',
              cancelUrl: 'https://library.example.com/fines',
            })
            return checkout
          },
          { public: true },
        )
        .get(
          '/status/:id',
          async ({ params }) => (await payments.get(params.id)) ?? { missing: true },
          { public: true },
        )
        .post(
          '/refund/:id',
          ({ params, query }) =>
            payments.refund(params.id, query.amount ? { amount: Number(query.amount) } : {}),
          { public: true },
        ),
    )

let counter = 0
const signed = async (
  app: ReturnType<typeof build>,
  event: object,
  options: { secret?: string; age?: number } = {},
) => {
  const body = JSON.stringify({ id: `evt_${++counter}`, ...event })
  return send(app, body, options)
}
const send = (
  app: ReturnType<typeof build>,
  body: string,
  options: { secret?: string; age?: number } = {},
) => {
  const t = Math.floor(Date.now() / 1000) - (options.age ?? 0)
  const v1 = createHmac('sha256', options.secret ?? WEBHOOK_SECRET)
    .update(`${t}.${body}`)
    .digest('hex')
  return app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${v1}` },
      body,
    }),
  )
}
const settle = async (count: number) => {
  for (let i = 0; i < 100 && heard.length < count; i++) await Bun.sleep(10)
}

describe('payments through Stripe Checkout', () => {
  it('checkout creates a payment-mode session with an inline price', async () => {
    const app = build()
    const res = await app.handle(
      new Request('http://localhost/fines/pay', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
    )
    expect(res.ok).toBe(true)
    const body = (await res.json()) as { id: string; url: string }
    expect(body.url).toBe(`https://checkout.stripe.test/c/pay/${body.id}`)
    const sent = requests.find((r) => r.method === 'POST')
    expect(sent?.auth).toBe('Bearer sk_test_123')
    expect(Object.fromEntries(sent?.form ?? [])).toEqual({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'inr',
      'line_items[0][price_data][unit_amount]': '25000',
      'line_items[0][price_data][product_data][name]': 'Late fee for Dune',
      success_url: 'https://library.example.com/paid',
      cancel_url: 'https://library.example.com/fines',
      client_reference_id: 'fine-7',
      customer_email: 'ada@example.com',
    })
  })

  const start = async (app: ReturnType<typeof build>) =>
    (await (
      await app.handle(
        new Request('http://localhost/fines/pay', {
          method: 'POST',
          headers: { origin: 'http://localhost' },
        }),
      )
    ).json()) as { id: string }
  const status = async (app: ReturnType<typeof build>, id: string) =>
    (await app.handle(new Request(`http://localhost/fines/status/${id}`))).json()

  it('get() maps a session to a state, and an unknown id to nothing', async () => {
    const app = build()
    const { id } = await start(app)
    expect(await status(app, id)).toEqual({
      id,
      reference: 'fine-7',
      state: 'pending',
      amount: 25000,
      currency: 'INR',
    })
    row(sessions, id).payment_status = 'paid'
    expect(await status(app, id)).toMatchObject({ state: 'paid' })
    row(sessions, id).payment_status = 'unpaid'
    row(sessions, id).status = 'expired'
    expect(await status(app, id)).toMatchObject({ state: 'expired' })
    expect(await status(app, 'cs_nope')).toEqual({ missing: true })
  })

  it('refund() refunds the payment of a paid checkout, all of it or a part', async () => {
    const app = build()
    const { id } = await start(app)
    const refund = (amount?: number) =>
      app.handle(
        new Request(`http://localhost/fines/refund/${id}${amount ? `?amount=${amount}` : ''}`, {
          method: 'POST',
          headers: { origin: 'http://localhost' },
        }),
      )
    // not paid yet: nothing to refund
    expect((await refund()).status).toBeGreaterThanOrEqual(400)
    Object.assign(row(sessions, id), {
      payment_status: 'paid',
      status: 'complete',
      payment_intent: 'pi_1',
    })
    requests.length = 0
    const res = await refund(10_000)
    expect(await res.json()).toEqual({
      id: 're_1',
      state: 'succeeded',
      amount: 10000,
      currency: 'INR',
    })
    const sent = requests.find((r) => r.path === '/v1/refunds')
    expect(Object.fromEntries(sent?.form ?? [])).toEqual({
      payment_intent: 'pi_1',
      amount: '10000',
    })
    // a second refund: Stripe refuses
    expect((await refund()).status).toBeGreaterThanOrEqual(400)
  })

  it('an invalid amount never reaches Stripe', async () => {
    const app = build()
    const { id } = await start(app)
    requests.length = 0
    const res = await app.handle(
      new Request(`http://localhost/fines/refund/${id}?amount=0.5`, {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
    )
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(requests).toHaveLength(0)
  })

  it('a Stripe failure is a StripeError with its status and code', async () => {
    const app = build()
    process.env.STRIPE_SECRET_KEY = 'sk_test_wrong'
    const bad = build()
    process.env.STRIPE_SECRET_KEY = 'sk_test_123'
    expect(app).toBeDefined()
    const res = await bad.handle(
      new Request('http://localhost/fines/pay', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
    )
    expect(res.status).toBe(500)
    expect(new StripeError('x', 401, undefined, false).retryable).toBe(false)
  })
})

describe('the webhook route', () => {
  const paidSession = {
    id: 'cs_9',
    client_reference_id: 'fine-9',
    amount_total: 5000,
    currency: 'inr',
    payment_status: 'paid',
  }

  beforeEach(() => {
    heard.length = 0
  })

  it('a paid checkout.session.completed emits PaymentSucceeded', async () => {
    const app = build()
    const res = await signed(app, {
      type: 'checkout.session.completed',
      data: { object: paidSession },
    })
    expect(res.ok).toBe(true)
    await settle(1)
    expect(heard).toEqual([
      {
        name: 'succeeded',
        data: {
          paymentId: 'cs_9',
          reference: 'fine-9',
          amount: 5000,
          currency: 'INR',
          provider: 'stripe',
        },
      },
    ])
  })

  it('an unpaid completion (delayed method) waits for async_payment_succeeded', async () => {
    const app = build()
    const unpaid = { ...paidSession, payment_status: 'unpaid' }
    await signed(app, { type: 'checkout.session.completed', data: { object: unpaid } })
    await Bun.sleep(50)
    expect(heard).toEqual([])
    await signed(app, {
      type: 'checkout.session.async_payment_succeeded',
      data: { object: paidSession },
    })
    await settle(1)
    expect(heard.map((h) => h.name)).toEqual(['succeeded'])
  })

  it('async failure and expiry emit PaymentFailed with the reason', async () => {
    const app = build()
    await signed(app, {
      type: 'checkout.session.async_payment_failed',
      data: { object: paidSession },
    })
    await signed(app, {
      type: 'checkout.session.expired',
      data: { object: { ...paidSession, payment_status: 'unpaid' } },
    })
    await settle(2)
    expect(heard.map((h) => (h.data as { reason: string }).reason).sort()).toEqual([
      'expired',
      'failed',
    ])
  })

  it('refund.created finds the checkout of the payment and emits PaymentRefunded', async () => {
    const app = build()
    sessions.set('cs_r', {
      ...paidSession,
      id: 'cs_r',
      client_reference_id: 'fine-r',
      payment_intent: 'pi_r',
    })
    const res = await signed(app, {
      type: 'refund.created',
      data: {
        object: {
          id: 're_9',
          status: 'succeeded',
          amount: 1200,
          currency: 'inr',
          payment_intent: 'pi_r',
        },
      },
    })
    expect(res.ok).toBe(true)
    await settle(1)
    expect(heard).toEqual([
      {
        name: 'refunded',
        data: {
          paymentId: 'cs_r',
          reference: 'fine-r',
          amount: 1200,
          currency: 'INR',
          provider: 'stripe',
        },
      },
    ])
  })

  it('a refund of a payment that was not a checkout, a failed refund and unknown events are acknowledged and ignored', async () => {
    const app = build()
    const refunds = [
      { id: 're_a', status: 'succeeded', amount: 1, currency: 'inr', payment_intent: 'pi_unknown' },
      { id: 're_b', status: 'failed', amount: 1, currency: 'inr', payment_intent: 'pi_r' },
    ]
    for (const object of refunds)
      expect((await signed(app, { type: 'refund.created', data: { object } })).ok).toBe(true)
    expect((await signed(app, { type: 'customer.created', data: { object: {} } })).ok).toBe(true)
    await Bun.sleep(50)
    expect(heard).toEqual([])
  })

  it('the same Stripe event delivered again (a retry has a new signature) emits once', async () => {
    const app = build()
    const body = JSON.stringify({
      id: 'evt_dup',
      type: 'checkout.session.completed',
      data: { object: paidSession },
    })
    expect((await send(app, body)).ok).toBe(true)
    await Bun.sleep(1100) // a different timestamp, so a different signature, as with a real retry
    const again = await send(app, body)
    expect(again.ok).toBe(true)
    expect(await again.json()).toEqual({ received: true, duplicate: true })
    await Bun.sleep(50)
    expect(heard).toHaveLength(1)
  })

  it('refuses a forged signature, a stale one, and no signature', async () => {
    const app = build()
    const event = { type: 'checkout.session.completed', data: { object: paidSession } }
    expect((await signed(app, event, { secret: 'whsec_other' })).status).toBe(401)
    expect((await signed(app, event, { age: 3600 })).status).toBe(401)
    const bare = await app.handle(
      new Request('http://localhost/payments/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(bare.status).toBe(401)
    await Bun.sleep(50)
    expect(heard).toEqual([])
  })

  it('a failing lookup answers an error so Stripe retries, and the retry is not taken for a duplicate', async () => {
    const app = build({ apiBase: 'http://localhost:1' })
    sessions.set('cs_r', { ...paidSession, id: 'cs_r', payment_intent: 'pi_r' })
    const body = JSON.stringify({
      id: 'evt_retry',
      type: 'refund.created',
      data: {
        object: {
          id: 're_x',
          status: 'succeeded',
          amount: 5,
          currency: 'inr',
          payment_intent: 'pi_r',
        },
      },
    })
    expect((await send(app, body)).status).toBeGreaterThanOrEqual(500)
    expect((await send(app, body)).status).toBeGreaterThanOrEqual(500)
  })

  it('mounts at the prefix option', async () => {
    const app = build({ prefix: '/billing' })
    const res = await app.handle(
      new Request('http://localhost/billing/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(res.status).toBe(401)
  })
})
