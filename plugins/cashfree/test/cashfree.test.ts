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
import { CashfreeError, cashfree } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

/** A stand-in for Cashfree's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const requests: { method: string; path: string; headers: Headers; body: Json }[] = []
const SECRET = 'cfsk_ma_test_1'
const links = new Map<string, Json>()
const orders = new Map<string, Json>()

function answer(method: string, path: string, body: Json, _url: URL, headers: Headers): Response {
  if (headers.get('x-client-secret') !== SECRET || !headers.get('x-api-version'))
    return Response.json(
      { message: 'authentication Failed', code: 'request_failed' },
      { status: 401 },
    )
  if (method === 'POST' && path === '/links') {
    const link = {
      ...body,
      link_status: 'ACTIVE',
      link_url: `https://payments-test.cashfree.com/links/${links.size}`,
    }
    links.set(body.link_id, link)
    return Response.json(link)
  }
  const missing = () =>
    Response.json({ message: 'link not found', code: 'link_not_found' }, { status: 404 })
  const [, kind, id, more] = path.split('/')
  if (kind === 'links' && more === 'orders') {
    return Response.json([...orders.values()].filter((o) => o.link_id === id))
  }
  if (kind === 'links') return links.has(id ?? '') ? Response.json(links.get(id ?? '')) : missing()
  if (kind === 'orders' && method === 'POST') {
    return Response.json({
      ...body,
      order_id: id,
      refund_currency: 'INR',
      refund_status: 'PENDING',
    })
  }
  if (kind === 'orders') return Response.json(orders.get(id ?? ''))
  return new Response('no', { status: 404 })
}

beforeAll(async () => {
  process.env.CASHFREE_CLIENT_ID = 'TEST1'
  process.env.CASHFREE_CLIENT_SECRET = SECRET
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
const build = (extra: Parameters<typeof cashfree>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(cashfree({ apiBase: `http://localhost:${api.port}`, ...extra }))
    .use(
      on(PaymentSucceeded, (data) => void heard.push({ name: 'succeeded', data }), { name: 'a' }),
    )
    .use(on(PaymentFailed, (data) => void heard.push({ name: 'failed', data }), { name: 'b' }))
    .use(on(PaymentRefunded, (data) => void heard.push({ name: 'refunded', data }), { name: 'c' }))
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
            if (!(error instanceof CashfreeError)) throw error
            const { message, status, code, retryable } = error
            return { error: { message, status, code, retryable } }
          }
        }),
    )
type App = ReturnType<typeof build>

const REQUEST = {
  amount: 25_050,
  currency: 'INR',
  reference: 'fine-7',
  description: 'Late fee for Dune',
  customerEmail: 'ada@example.com',
  customerPhone: '+919876543210',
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

const deliver = (app: App, event: object, secret = SECRET) => {
  const body = JSON.stringify(event)
  const at = String(Date.now())
  return app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-timestamp': at,
        'x-webhook-signature': createHmac('sha256', secret)
          .update(at + body)
          .digest('base64'),
      },
      body,
    }),
  )
}
const pay = (id: string) => {
  links.get(id).link_status = 'PAID'
  orders.set(`CFPay_${id}`, { order_id: `CFPay_${id}`, order_status: 'PAID', link_id: id })
}
/** A link as webhooks have it: with amounts as text. */
const told = (id: string, link_status: string) => ({
  type: 'PAYMENT_LINK_EVENT',
  data: { ...links.get(id), link_status, link_amount: '250.50' },
})

describe('cashfree', () => {
  it('starts a checkout: a link with an id of its own, in rupees, our reference in a note', async () => {
    const made = await post(build(), '/fines/pay')
    expect(made.url).toStartWith('https://payments-test.cashfree.com/links/')
    expect(requests[0]?.body).toEqual({
      link_id: made.id,
      link_amount: 250.5,
      link_currency: 'INR',
      link_purpose: 'Late fee for Dune',
      customer_details: { customer_phone: '+919876543210', customer_email: 'ada@example.com' },
      link_partial_payments: false,
      link_notify: { send_sms: false, send_email: false },
      link_notes: { temenos_reference: 'fine-7' },
      link_meta: { return_url: 'https://library.example.com/paid' },
    })
    expect(made.id).toMatch(/^[A-Za-z0-9_-]{1,50}$/)
  })

  it('needs a phone number, and says so before asking Cashfree', async () => {
    const app = createApp({ logger: { level: 'silent' } })
      .use(cashfree({ apiBase: `http://localhost:${api.port}` }))
      .use(
        routes('/pay', { public: true }).post('/', async () => {
          const { customerPhone: _, ...request } = REQUEST
          const error = await payments.checkout(request).catch((e: unknown) => e)
          return { ours: error instanceof CashfreeError, message: String(error) }
        }),
      )
    const res = await app.handle(
      new Request('http://localhost/pay/', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
    )
    const said = (await res.json()) as Json
    expect(said.ours).toBe(true)
    expect(said.message).toContain('customerPhone')
    expect(requests).toHaveLength(0)
  })

  it('get: every state, and null for an unknown link', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    for (const [theirs, state] of [
      ['ACTIVE', 'pending'],
      ['PAID', 'paid'],
      ['EXPIRED', 'expired'],
      ['CANCELLED', 'cancelled'],
    ]) {
      links.get(id).link_status = theirs
      expect(await status(app, id)).toEqual({
        id,
        reference: 'fine-7',
        state,
        amount: 25_050,
        currency: 'INR',
      })
    }
    expect(await status(app, 'nope')).toBeNull()
  })

  it('refunds the paid order of a link, all of it or a part', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await post(app, `/fines/refund/${id}`)).error).toMatchObject({ status: 400 })
    pay(id)
    const part = await post(app, `/fines/refund/${id}?amount=1050`)
    expect(part).toMatchObject({ state: 'pending', amount: 1050, currency: 'INR' })
    expect(requests.at(-1)).toMatchObject({
      path: `/orders/CFPay_${id}/refunds`,
      body: { refund_amount: 10.5, refund_id: part.id, refund_note: `temenos:${id}` },
    })
    expect(part.id).toMatch(/^[a-z0-9]{3,40}$/)
    expect((await post(app, `/fines/refund/${id}`)).amount).toBe(25_050)
  })

  it('webhook: emits paid, expired and cancelled', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const about = {
      paymentId: id,
      reference: 'fine-7',
      amount: 25_050,
      currency: 'INR',
      provider: 'cashfree',
    }
    expect((await deliver(app, told(id, 'PAID'))).status).toBe(201)
    await deliver(app, told(id, 'EXPIRED'))
    await deliver(app, told(id, 'CANCELLED'))
    expect(heard).toEqual([
      { name: 'succeeded', data: about },
      { name: 'failed', data: { ...about, reason: 'expired' } },
      { name: 'failed', data: { ...about, reason: 'cancelled' } },
    ])
  })

  it('webhook: a refund finds its link by our note, or by its order', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    pay(id)
    const refund = {
      refund_id: 'r1',
      order_id: `CFPay_${id}`,
      refund_amount: 10.5,
      refund_currency: 'INR',
      refund_status: 'SUCCESS',
    }
    const type = 'REFUND_STATUS_WEBHOOK'
    await deliver(app, { type, data: { refund: { ...refund, refund_status: 'PENDING' } } })
    expect(heard).toEqual([])
    await deliver(app, { type, data: { refund: { ...refund, refund_note: `temenos:${id}` } } })
    await deliver(app, { type, data: { refund: { ...refund, refund_note: 'from the dashboard' } } })
    const data = {
      paymentId: id,
      reference: 'fine-7',
      amount: 1050,
      currency: 'INR',
      provider: 'cashfree',
    }
    expect(heard).toEqual([
      { name: 'refunded', data },
      { name: 'refunded', data },
    ])
    orders.set('other', { order_id: 'other', order_status: 'PAID' })
    const other = { ...refund, order_id: 'other' }
    expect((await deliver(app, { type, data: { refund: other } })).status).toBe(201)
    expect(heard).toHaveLength(2)
  })

  it('webhook: refuses a forged one and leaves links made elsewhere alone', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await deliver(app, told(id, 'PAID'), 'other')).status).toBe(401)
    links.get(id).link_notes = null
    expect((await deliver(app, told(id, 'PAID'))).status).toBe(201)
    expect(heard).toEqual([])
  })
})
