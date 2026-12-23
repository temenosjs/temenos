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
import { PaystackError, paystack } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

/** A stand-in for Paystack's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const requests: { method: string; path: string; headers: Headers; body: Json }[] = []
const SECRET = 'whsec_paystack_test'
const transactions = new Map<string, Json>()

function answer(method: string, path: string, body: Json, _url: URL, headers: Headers): Response {
  if (headers.get('authorization') !== 'Bearer sk_test_1')
    return Response.json({ status: false, message: 'Invalid key' }, { status: 401 })
  if (method === 'POST' && path === '/transaction/initialize') {
    const reference = `ps${transactions.size + 1}`
    transactions.set(reference, {
      reference,
      status: 'abandoned',
      amount: Number(body.amount),
      currency: body.currency,
      metadata: JSON.parse(body.metadata),
    })
    const data = {
      reference,
      access_code: 'x',
      authorization_url: `https://checkout.paystack.com/${reference}`,
    }
    return Response.json({ status: true, message: 'Authorization URL created', data })
  }
  if (path.startsWith('/transaction/verify/')) {
    const data = transactions.get(path.slice('/transaction/verify/'.length))
    return data
      ? Response.json({ status: true, message: 'Verification successful', data })
      : Response.json(
          { status: false, message: 'Transaction reference not found.' },
          { status: 400 },
        )
  }
  if (method === 'POST' && path === '/refund') {
    const of = transactions.get(body.transaction)
    const data = {
      id: 3018284,
      status: 'pending',
      amount: body.amount ?? of.amount,
      currency: of.currency,
    }
    return Response.json({ status: true, message: 'Refund has been queued for processing', data })
  }
  return new Response('no', { status: 404 })
}

beforeAll(async () => {
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_1'
  process.env.PAYSTACK_WEBHOOK_SECRET = SECRET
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
const build = (extra: Parameters<typeof paystack>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(paystack({ apiBase: `http://localhost:${api.port}`, ...extra }))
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
            if (!(error instanceof PaystackError)) throw error
            const { message, status, code, retryable } = error
            return { error: { message, status, code, retryable } }
          }
        }),
    )
type App = ReturnType<typeof build>

const REQUEST = {
  amount: 25_050,
  currency: 'NGN',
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

const deliver = (app: App, event: object, secret = SECRET) => {
  const body = JSON.stringify(event)
  const at = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha512', secret).update(`${at}.${body}`).digest('hex')
  return app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'paystack-signature': `t=${at},v1=whk_1:${signature}`,
      },
      body,
    }),
  )
}

describe('paystack', () => {
  it('starts a checkout: the amount in minor units, our reference and the cancel page along', async () => {
    const made = await post(build(), '/fines/pay')
    expect(made).toEqual({ id: made.id, url: `https://checkout.paystack.com/${made.id}` })
    const sent = requests[0]?.body
    expect(sent).toMatchObject({
      email: 'ada@example.com',
      amount: '25050',
      currency: 'NGN',
      callback_url: 'https://library.example.com/paid',
    })
    expect(JSON.parse(sent.metadata)).toMatchObject({
      temenos_reference: 'fine-7',
      cancel_action: 'https://library.example.com/fines',
      custom_fields: [{ value: 'Late fee for Dune' }],
    })
  })

  it('needs an email address, and says so before asking Paystack', async () => {
    const app = createApp({ logger: { level: 'silent' } })
      .use(paystack({ apiBase: `http://localhost:${api.port}` }))
      .use(
        routes('/pay', { public: true }).post('/', async () => {
          const { customerEmail: _, ...request } = REQUEST
          const error = await payments.checkout(request).catch((e: unknown) => e)
          return { ours: error instanceof PaystackError, message: String(error) }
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
    expect(said.message).toContain('customerEmail')
    expect(requests).toHaveLength(0)
  })

  it('get: pending, then paid, also after a full refund; null for an unknown one', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    const about = { id, reference: 'fine-7', amount: 25_050, currency: 'NGN' }
    expect(await status(app, id)).toEqual({ ...about, state: 'pending' })
    transactions.get(id).status = 'success'
    expect(await status(app, id)).toEqual({ ...about, state: 'paid' })
    transactions.get(id).status = 'reversed'
    // Paystack also gives the metadata as text
    transactions.get(id).metadata = JSON.stringify(transactions.get(id).metadata)
    expect(await status(app, id)).toEqual({ ...about, state: 'paid' })
    expect(await status(app, 'nope')).toBeNull()
  })

  it('refunds all or a part, and not what is unpaid or refunded', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await post(app, `/fines/refund/${id}`)).error).toMatchObject({
      status: 400,
      retryable: false,
    })
    transactions.get(id).status = 'success'
    expect(await post(app, `/fines/refund/${id}?amount=50`)).toEqual({
      id: '3018284',
      state: 'pending',
      amount: 50,
      currency: 'NGN',
    })
    expect(requests.at(-1)?.body).toEqual({ transaction: id, amount: 50 })
    expect((await post(app, `/fines/refund/${id}`)).amount).toBe(25_050)
    expect(requests.at(-1)?.body).toEqual({ transaction: id })
    transactions.get(id).status = 'reversed'
    expect((await post(app, `/fines/refund/${id}`)).error.message).toContain('already')
  })

  it('webhook: emits paid and refunded, once per delivery', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    transactions.get(id).status = 'success'
    const about = { paymentId: id, reference: 'fine-7', currency: 'NGN', provider: 'paystack' }
    const event = { event: 'charge.success', data: transactions.get(id) }
    expect((await deliver(app, event)).status).toBe(201)
    expect(heard).toEqual([{ name: 'succeeded', data: { ...about, amount: 25_050 } }])
    expect((await deliver(app, event)).status).toBe(401) // the same again
    const refund = {
      transaction_reference: id,
      refund_reference: null,
      amount: '50',
      currency: 'NGN',
    }
    await deliver(app, { event: 'refund.pending', data: refund })
    await deliver(app, { event: 'refund.processed', data: refund })
    expect(heard.slice(1)).toEqual([{ name: 'refunded', data: { ...about, amount: 50 } }])
  })

  it('webhook: refuses a forged one and leaves payments made elsewhere alone', async () => {
    const app = build({ prefix: '/payments/' })
    const data = { reference: 'x', status: 'success', amount: 1, currency: 'NGN', metadata: '' }
    expect((await deliver(app, { event: 'charge.success', data }, 'whsec_other')).status).toBe(401)
    expect((await deliver(app, { event: 'charge.success', data })).status).toBe(201)
    expect(heard).toEqual([])
  })
})
