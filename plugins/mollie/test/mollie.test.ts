import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

import {
  createApp,
  on,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  payments,
  routes,
} from 'temenos'
import { MollieError, mollie } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

/** A stand-in for Mollie's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const requests: { method: string; path: string; headers: Headers; body: Json }[] = []
const SECRET = 'a-long-random-text-of-ours'
const all = new Map<string, Json>()
/** Other plugins read APP_URL too, and their tests may run in this process after these. */
const appUrl = process.env.APP_URL

function answer(method: string, path: string, body: Json, url: URL, headers: Headers): Response {
  if (headers.get('authorization') !== 'Bearer test_1')
    return Response.json(
      { status: 401, title: 'Unauthorized Request', detail: 'Missing authentication' },
      { status: 401 },
    )
  if (method === 'POST' && path === '/v2/payments') {
    const id = `tr_${all.size + 1}`
    const made = {
      ...body,
      id,
      status: 'open',
      _links: { checkout: { href: `https://www.mollie.com/checkout/${id}` } },
      _embedded: { refunds: [] },
    }
    all.set(id, made)
    return Response.json(made, { status: 201 })
  }
  const [, , , id, more] = path.split('/')
  const found = all.get(id ?? '')
  if (!found)
    return Response.json(
      { status: 404, title: 'Not Found', detail: 'No payment exists' },
      { status: 404 },
    )
  if (method === 'POST' && more === 'refunds')
    return Response.json({ id: 're_1', status: 'pending', amount: body.amount }, { status: 201 })
  const { _embedded, ...plain } = found
  return Response.json(url.searchParams.get('embed') === 'refunds' ? found : plain)
}

beforeAll(async () => {
  process.env.MOLLIE_API_KEY = 'test_1'
  process.env.MOLLIE_WEBHOOK_SECRET = SECRET
  process.env.APP_URL = 'https://api.example.com'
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
  if (appUrl === undefined) delete process.env.APP_URL
  else process.env.APP_URL = appUrl
  api.stop(true)
})
beforeEach(() => {
  requests.length = 0
  heard.length = 0
})

const heard: { name: string; data: Json }[] = []
const build = (extra: Parameters<typeof mollie>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(mollie({ apiBase: `http://localhost:${api.port}`, ...extra }))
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
            if (!(error instanceof MollieError)) throw error
            const { message, status, code, retryable } = error
            return { error: { message, status, code, retryable } }
          }
        }),
    )
type App = ReturnType<typeof build>

const REQUEST = {
  amount: 25_050,
  currency: 'EUR',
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

const deliver = (app: App, id: string, key = SECRET) =>
  app.handle(
    new Request(`http://localhost/payments/webhook?key=${key}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `id=${id}`,
    }),
  )
const ABOUT = { reference: 'fine-7', amount: 25_050, currency: 'EUR', provider: 'mollie' }

describe('mollie', () => {
  it('starts a checkout, telling Mollie where to call', async () => {
    const made = await post(build(), '/fines/pay')
    expect(made).toEqual({ id: made.id, url: `https://www.mollie.com/checkout/${made.id}` })
    expect(requests[0]?.body).toEqual({
      amount: { currency: 'EUR', value: '250.50' },
      description: 'Late fee for Dune',
      redirectUrl: 'https://library.example.com/paid',
      cancelUrl: 'https://library.example.com/fines',
      webhookUrl: `https://api.example.com/payments/webhook?key=${SECRET}`,
      metadata: { temenos_reference: 'fine-7' },
    })
  })

  it('the address follows prefix and baseUrl; currencies without decimals have none', async () => {
    const app = build({ prefix: '/payments/mollie', baseUrl: 'https://eu.example.com/' })
    await post(app, '/fines/pay', { currency: 'JPY', amount: 500 })
    expect(requests[0]?.body.amount).toEqual({ currency: 'JPY', value: '500' })
    expect(requests[0]?.body.webhookUrl).toStartWith(
      'https://eu.example.com/payments/mollie/webhook?key=',
    )
  })

  it('get: every state, and null for an unknown payment', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    for (const [theirs, state] of [
      ['open', 'pending'],
      ['paid', 'paid'],
      ['expired', 'expired'],
      ['canceled', 'cancelled'],
      ['failed', 'cancelled'],
    ]) {
      all.get(id).status = theirs
      const { provider: _, ...about } = ABOUT
      expect(await status(app, id)).toEqual({ id, state, ...about })
    }
    expect(await status(app, 'tr_none')).toBeNull()
  })

  it('refunds all or a part, and not what is unpaid', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await post(app, `/fines/refund/${id}`)).error).toMatchObject({ status: 400 })
    all.get(id).status = 'paid'
    expect(await post(app, `/fines/refund/${id}?amount=1050`)).toEqual({
      id: 're_1',
      state: 'pending',
      amount: 1050,
      currency: 'EUR',
    })
    expect(requests.at(-1)?.body.amount).toEqual({ currency: 'EUR', value: '10.50' })
    expect((await post(app, `/fines/refund/${id}`)).amount).toBe(25_050)
  })

  it('webhook: asks Mollie what happened and tells each thing once', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await deliver(app, id)).status).toBe(201) // still open: nothing to tell
    expect(heard).toEqual([])
    Object.assign(all.get(id), { status: 'paid', paidAt: new Date().toISOString() })
    await deliver(app, id)
    await deliver(app, id)
    expect(heard).toEqual([{ name: 'succeeded', data: { paymentId: id, ...ABOUT } }])
    const refund = {
      id: `re_${id}`,
      status: 'pending',
      amount: { currency: 'EUR', value: '10.50' },
    }
    all.get(id)._embedded.refunds.push(refund)
    await deliver(app, id)
    expect(heard).toHaveLength(1)
    refund.status = 'refunded'
    await deliver(app, id)
    await deliver(app, id)
    expect(heard.slice(1)).toEqual([
      { name: 'refunded', data: { paymentId: id, ...ABOUT, amount: 1050 } },
    ])
  })

  it('webhook: refunding an old payment does not say again that it was paid', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const amount = { currency: 'EUR', value: '250.50' }
    Object.assign(all.get(id), {
      status: 'paid',
      paidAt: '2026-01-05T10:00:00+00:00',
      _embedded: { refunds: [{ id: `re_${id}`, status: 'refunded', amount }] },
    })
    await deliver(app, id)
    expect(heard.map((h) => h.name)).toEqual(['refunded'])
  })

  it('webhook: failed, expired and cancelled', async () => {
    const app = build()
    for (const [theirs, reason] of [
      ['failed', 'failed'],
      ['expired', 'expired'],
      ['canceled', 'cancelled'],
    ]) {
      const { id } = await post(app, '/fines/pay')
      all.get(id).status = theirs
      await deliver(app, id)
      expect(heard.at(-1)).toEqual({ name: 'failed', data: { paymentId: id, ...ABOUT, reason } })
    }
  })

  it('webhook: refuses a call without our secret, and answers 2xx for ids that are not ours', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    requests.length = 0
    expect((await deliver(app, id, 'wrong')).status).toBe(401)
    expect((await deliver(app, id, '')).status).toBe(401)
    expect(requests).toHaveLength(0) // nobody else can make the app ask Mollie
    expect((await deliver(app, 'tr_none')).status).toBe(201)
    Object.assign(all.get(id), { status: 'paid', metadata: null })
    expect((await deliver(app, id)).status).toBe(201)
    expect(heard).toEqual([])
  })

  it('does not start without a public address', async () => {
    process.env.APP_URL = ''
    try {
      const res = await build().handle(new Request('http://localhost/fines/status/tr_1'))
      expect(res.status).toBe(500)
    } finally {
      process.env.APP_URL = 'https://api.example.com'
    }
  })
})
