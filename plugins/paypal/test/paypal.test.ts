import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createApp,
  on,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  payments,
  routes,
} from 'temenos'
import { PayPalError, paypal } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

/** A stand-in for PayPal's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const requests: { method: string; path: string; headers: Headers; body: Json }[] = []
const WEBHOOK_ID = '1JE4291016473214C'
const CERT = 'https://api.paypal.com/v1/notifications/certs/CERT-plugin'
const orders = new Map<string, Json>()
const realFetch = globalThis.fetch
let key: KeyObject
let tokens = 0
let refuse: Json

function answer(method: string, path: string, body: Json, _url: URL, headers: Headers): Response {
  if (path === '/v1/oauth2/token') {
    const basic = `Basic ${Buffer.from('id:secret').toString('base64')}`
    return headers.get('authorization') === basic && body === 'grant_type=client_credentials'
      ? Response.json({ access_token: `token-${++tokens}`, expires_in: 32_400 })
      : Response.json(
          { error: 'invalid_client', error_description: 'Client Authentication failed' },
          { status: 401 },
        )
  }
  if (headers.get('authorization') !== `Bearer token-${tokens}`)
    return Response.json({ error: 'invalid_token' }, { status: 401 })
  if (method === 'POST' && path === '/v2/checkout/orders') {
    const id = `ORDER${orders.size + 1}`
    const { payment_source: _, ...rest } = body
    orders.set(id, { ...rest, id, status: 'PAYER_ACTION_REQUIRED' })
    const links = [{ rel: 'payer-action', href: `https://www.paypal.com/checkoutnow?token=${id}` }]
    return Response.json({ id, status: 'PAYER_ACTION_REQUIRED', links })
  }
  const missing = () =>
    Response.json(
      { name: 'RESOURCE_NOT_FOUND', message: 'The specified resource does not exist.' },
      { status: 404 },
    )
  const id = path.split('/')[4] ?? ''
  if (path.startsWith('/v2/checkout/orders/')) {
    const order = orders.get(id)
    if (!order) return missing()
    if (path.endsWith('/capture')) {
      if (refuse) return Response.json(refuse, { status: 422 })
      order.status = 'COMPLETED'
      order.purchase_units[0].payments = { captures: [{ id: `CAP${id}`, status: 'COMPLETED' }] }
    }
    return Response.json(order)
  }
  if (path.endsWith('/refund'))
    return Response.json({
      id: 'REF1',
      status: 'COMPLETED',
      amount: body.amount ?? { currency_code: 'USD', value: '250.50' },
    })
  if (path.startsWith('/v2/payments/captures/')) return Response.json(capture(id.slice(3)))
  return missing()
}

beforeAll(async () => {
  process.env.PAYPAL_CLIENT_ID = 'id'
  process.env.PAYPAL_CLIENT_SECRET = 'secret'
  process.env.PAYPAL_WEBHOOK_ID = WEBHOOK_ID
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
  const dir = await mkdtemp(join(tmpdir(), 'paypal-'))
  const [keyFile, certFile] = [join(dir, 'key.pem'), join(dir, 'cert.pem')]
  const made = Bun.spawnSync(
    // biome-ignore format: one command
    ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-keyout', keyFile, '-out', certFile],
  )
  expect(made.exitCode).toBe(0)
  key = createPrivateKey(await readFile(keyFile, 'utf8'))
  const certificate = await readFile(certFile, 'utf8')
  await rm(dir, { recursive: true })
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    input === CERT ? new Response(certificate) : realFetch(input, init)) as typeof fetch
})
afterAll(() => {
  api.stop(true)
  globalThis.fetch = realFetch
})
beforeEach(() => {
  requests.length = 0
  heard.length = 0
})

const heard: { name: string; data: Json }[] = []
const build = (extra: Parameters<typeof paypal>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(paypal({ apiBase: `http://localhost:${api.port}`, ...extra }))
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
            if (!(error instanceof PayPalError)) throw error
            const { message, status, code, retryable } = error
            return { error: { message, status, code, retryable } }
          }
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

function capture(orderId: string) {
  return { id: `CAP${orderId}`, supplementary_data: { related_ids: { order_id: orderId } } }
}
let counter = 0
const deliver = (app: App, event_type: string, resource: object, webhookId = WEBHOOK_ID) => {
  const body = JSON.stringify({ id: 'WH-1', event_type, resource })
  const id = `transmission-${++counter}`
  const time = new Date().toISOString()
  const text = `${id}|${time}|${webhookId}|${Bun.hash.crc32(body)}`
  return app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'paypal-transmission-id': id,
        'paypal-transmission-time': time,
        'paypal-transmission-sig': sign('sha256', Buffer.from(text), key).toString('base64'),
        'paypal-cert-url': CERT,
        'paypal-auth-algo': 'SHA256withRSA',
      },
      body,
    }),
  )
}
const ABOUT = { reference: 'fine-7', amount: 25_050, currency: 'USD', provider: 'paypal' }
const captures = () => requests.filter((r) => r.path.endsWith('/capture'))

describe('paypal', () => {
  it('starts a checkout with one access token for many calls', async () => {
    const app = build()
    const made = await post(app, '/fines/pay')
    expect(made).toEqual({
      id: made.id,
      url: `https://www.paypal.com/checkoutnow?token=${made.id}`,
    })
    const sent = requests.find((r) => r.path === '/v2/checkout/orders')
    expect(sent?.body).toEqual({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: 'temenos',
          custom_id: 'fine-7',
          description: 'Late fee for Dune',
          amount: { currency_code: 'USD', value: '250.50' },
        },
      ],
      payment_source: {
        paypal: {
          email_address: 'ada@example.com',
          experience_context: {
            return_url: 'https://library.example.com/paid',
            cancel_url: 'https://library.example.com/fines',
            user_action: 'PAY_NOW',
            shipping_preference: 'NO_SHIPPING',
          },
        },
      },
    })
    expect(sent?.headers.get('paypal-request-id')).toBeTruthy()
    await status(app, made.id)
    expect(requests.filter((r) => r.path === '/v1/oauth2/token')).toHaveLength(1)
  })

  it('asks for a new token when PayPal no longer takes the old one', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    tokens++ // the token the app holds stops working
    expect((await status(app, id)).state).toBe('pending')
  })

  it('currencies without decimals: whole amounts only', async () => {
    const app = build()
    await post(app, '/fines/pay', { currency: 'JPY', amount: 500 })
    await post(app, '/fines/pay', { currency: 'HUF', amount: 50_000 })
    const values = requests
      .filter((r) => r.path === '/v2/checkout/orders')
      .map((r) => r.body.purchase_units[0].amount.value)
    expect(values).toEqual(['500', '500'])
    const res = await post(app, '/fines/pay', { currency: 'HUF', amount: 50_050 })
    expect(res.url).toBeUndefined()
  })

  it('collects the money when the customer approved it, and tells when it is there', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    orders.get(id).status = 'APPROVED'
    expect((await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id })).status).toBe(201)
    expect(captures()).toHaveLength(1)
    expect(captures()[0]?.headers.get('paypal-request-id')).toBe(`temenos-capture-${id}`)
    expect(heard).toEqual([]) // PayPal says so in an event of its own
    await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id })
    expect(captures()).toHaveLength(1) // told twice, collected once
    await deliver(app, 'PAYMENT.CAPTURE.COMPLETED', capture(id))
    expect(heard).toEqual([{ name: 'succeeded', data: { paymentId: id, ...ABOUT } }])
    const { provider: _, ...about } = ABOUT
    expect(await status(app, id)).toEqual({ id, state: 'paid', ...about })
  })

  it('says a payment succeeded only when PayPal has the money of the order', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    // the event names an order of ours whose money was never collected
    await deliver(app, 'PAYMENT.CAPTURE.COMPLETED', capture(id))
    orders.get(id).status = 'APPROVED'
    await deliver(app, 'PAYMENT.CAPTURE.COMPLETED', capture(id))
    expect(heard).toEqual([])
    expect((await status(app, id)).state).toBe('pending')
  })

  it('a refused payment method, a refused capture and a reversed approval are failures', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    orders.get(id).status = 'APPROVED'
    refuse = {
      name: 'UNPROCESSABLE_ENTITY',
      details: [{ issue: 'INSTRUMENT_DECLINED', description: 'The instrument was declined.' }],
    }
    expect((await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id })).status).toBe(201)
    refuse = { details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }
    await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id })
    refuse = undefined
    await deliver(app, 'PAYMENT.CAPTURE.DECLINED', capture(id))
    await deliver(app, 'CHECKOUT.PAYMENT-APPROVAL.REVERSED', { order_id: id })
    expect(heard.map((h) => [h.name, h.data.reason])).toEqual([
      ['failed', 'failed'],
      ['failed', 'failed'],
      ['failed', 'expired'],
    ])
    expect(heard[0]?.data).toEqual({ paymentId: id, ...ABOUT, reason: 'failed' })
  })

  it('refunds all or a part, and tells about refunds', async () => {
    const app = build()
    const { id } = await post(app, '/fines/pay')
    expect((await post(app, `/fines/refund/${id}`)).error).toMatchObject({ status: 400 })
    orders.get(id).status = 'APPROVED'
    await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id })
    const part = { id: 'REF1', state: 'succeeded', amount: 1050, currency: 'USD' }
    expect(await post(app, `/fines/refund/${id}?amount=1050`)).toEqual(part)
    expect(requests.at(-1)).toMatchObject({
      path: `/v2/payments/captures/CAP${id}/refund`,
      body: { amount: { currency_code: 'USD', value: '10.50' } },
    })
    expect((await post(app, `/fines/refund/${id}`)).amount).toBe(25_050)
    expect(requests.at(-1)?.body).toEqual({})
    await deliver(app, 'PAYMENT.CAPTURE.REFUNDED', {
      id: 'REF1',
      amount: { currency_code: 'USD', value: '10.50' },
      links: [
        { rel: 'self', href: 'https://api-m.paypal.com/v2/payments/refunds/REF1' },
        { rel: 'up', href: `https://api-m.paypal.com/v2/payments/captures/CAP${id}` },
      ],
    })
    expect(heard).toEqual([{ name: 'refunded', data: { paymentId: id, ...ABOUT, amount: 1050 } }])
  })

  it('never collects an order another app made on the same account', async () => {
    const app = build()
    orders.set('OTHER', {
      id: 'OTHER',
      status: 'APPROVED',
      purchase_units: [
        { reference_id: 'default', amount: { currency_code: 'USD', value: '1.00' } },
      ],
    })
    expect((await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id: 'OTHER' })).status).toBe(201)
    await deliver(app, 'PAYMENT.CAPTURE.COMPLETED', capture('OTHER'))
    expect(captures()).toHaveLength(0)
    expect(heard).toEqual([])
  })

  it('get answers null for an unknown order; a forged webhook is refused', async () => {
    const app = build()
    expect(await status(app, 'NOPE')).toBeNull()
    requests.length = 0
    expect((await deliver(app, 'CHECKOUT.ORDER.APPROVED', { id: 'x' }, 'other')).status).toBe(401)
    expect(requests).toHaveLength(0)
  })
})
