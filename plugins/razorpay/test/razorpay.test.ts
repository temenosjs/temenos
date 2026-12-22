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
import { RazorpayError, razorpay } from '../src'

/** A stand-in for Razorpay's API, written from its documentation (no real account was used). */
let api: ReturnType<typeof Bun.serve>
const links = new Map<string, Record<string, unknown>>()
const requests: {
  method: string
  path: string
  auth: string | null
  body: Record<string, unknown>
}[] = []
const WEBHOOK_SECRET = 'rzp-webhook-secret'
const AUTH = `Basic ${Buffer.from('rzp_test_id:rzp_secret').toString('base64')}`

beforeAll(() => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_id'
  process.env.RAZORPAY_KEY_SECRET = 'rzp_secret'
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET
  api = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = request.method === 'POST' ? await request.text() : ''
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {}
      requests.push({
        method: request.method,
        path: url.pathname + url.search,
        auth: request.headers.get('authorization'),
        body,
      })
      if (request.headers.get('authorization') !== AUTH) {
        return Response.json(
          { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } },
          { status: 401 },
        )
      }
      if (url.pathname === '/v1/payment_links' && request.method === 'POST') {
        for (const l of links.values()) {
          if (l.reference_id === body.reference_id) {
            return Response.json(
              {
                error: {
                  code: 'BAD_REQUEST_ERROR',
                  description: 'Payment link already exists with this reference_id',
                },
              },
              { status: 400 },
            )
          }
        }
        const id = `plink_${links.size + 1}`
        const created = {
          id,
          short_url: `https://rzp.io/i/${id}`,
          status: 'created',
          amount: body.amount,
          amount_paid: 0,
          currency: body.currency,
          reference_id: body.reference_id,
          payments: null,
        }
        links.set(id, created)
        return Response.json(created)
      }
      if (url.pathname === '/v1/payment_links' && request.method === 'GET') {
        const wanted = url.searchParams.get('payment_id')
        const found = [...links.values()].filter((l) =>
          (l.payments as { payment_id: string }[] | null)?.some((p) => p.payment_id === wanted),
        )
        return Response.json({ payment_links: found })
      }
      const one = url.pathname.match(/^\/v1\/payment_links\/(.+)$/)
      if (one) {
        const found = links.get(one[1] as string)
        return found
          ? Response.json(found)
          : Response.json(
              {
                error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' },
              },
              { status: 400 },
            )
      }
      const refund = url.pathname.match(/^\/v1\/payments\/(.+)\/refund$/)
      if (refund) {
        const owner = [...links.values()].find((l) =>
          (l.payments as { payment_id: string }[] | null)?.some((p) => p.payment_id === refund[1]),
        )
        if (!owner)
          return Response.json(
            { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' } },
            { status: 400 },
          )
        if (owner.refunded)
          return Response.json(
            {
              error: {
                code: 'BAD_REQUEST_ERROR',
                description: 'The payment has been fully refunded already.',
              },
            },
            { status: 400 },
          )
        owner.refunded = true
        return Response.json({
          id: 'rfnd_1',
          entity: 'refund',
          amount: body.amount ?? owner.amount,
          currency: owner.currency,
          payment_id: refund[1],
          status: 'processed',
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
const build = (extra: Parameters<typeof razorpay>[0] = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(razorpay({ apiBase: `http://localhost:${api.port}`, ...extra }))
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
          '/pay/:ref',
          ({ params }) =>
            payments.checkout({
              amount: 25_000,
              currency: 'INR',
              reference: params.ref,
              description: 'Late fee for Dune',
              customerEmail: 'ada@example.com',
              successUrl: 'https://library.example.com/paid',
              cancelUrl: 'https://library.example.com/fines',
            }),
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

const post = (app: ReturnType<typeof build>, path: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { origin: 'http://localhost' },
    }),
  )
const start = async (app: ReturnType<typeof build>, ref = 'fine-7') =>
  (await (await post(app, `/fines/pay/${ref}`)).json()) as { id: string; url: string }
const status = async (app: ReturnType<typeof build>, id: string) =>
  (await app.handle(new Request(`http://localhost/fines/status/${id}`))).json()

let counter = 0
const send = (
  app: ReturnType<typeof build>,
  event: object,
  options: { secret?: string; id?: string } = {},
) => {
  const body = JSON.stringify(event)
  const signature = createHmac('sha256', options.secret ?? WEBHOOK_SECRET)
    .update(body)
    .digest('hex')
  return app.handle(
    new Request('http://localhost/payments/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signature,
        'x-razorpay-event-id': options.id ?? `evt-${++counter}-${Date.now()}`,
      },
      body,
    }),
  )
}
const settle = async (count: number) => {
  for (let i = 0; i < 100 && heard.length < count; i++) await Bun.sleep(10)
}
const linkEvent = (event: string, entity: object) => ({
  entity: 'event',
  event,
  payload: { payment_link: { entity } },
})
const entity = {
  id: 'plink_9',
  reference_id: 'fine-9',
  amount: 5000,
  currency: 'INR',
  status: 'paid',
}

describe('payments through Razorpay Payment Links', () => {
  it('checkout creates a payment link and returns its short url', async () => {
    const app = build()
    const res = await post(app, '/fines/pay/fine-7')
    expect(res.ok).toBe(true)
    const body = (await res.json()) as { id: string; url: string }
    expect(body.url).toBe(`https://rzp.io/i/${body.id}`)
    const sent = requests.find((r) => r.method === 'POST')
    expect(sent?.auth).toBe(AUTH)
    expect(sent?.body).toEqual({
      amount: 25000,
      currency: 'INR',
      reference_id: 'fine-7',
      description: 'Late fee for Dune',
      customer: { email: 'ada@example.com' },
      callback_url: 'https://library.example.com/paid',
      callback_method: 'get',
    })
  })

  it('a reference used before is refused by Razorpay: it surfaces as an error', async () => {
    const app = build()
    await start(app, 'dup-1')
    expect((await post(app, '/fines/pay/dup-1')).status).toBe(500)
  })

  it('refuses a reference Razorpay would reject before calling it', async () => {
    const app = build()
    requests.length = 0
    const res = await post(app, `/fines/pay/${'x'.repeat(41)}`)
    expect(res.status).toBe(500)
    expect(requests).toHaveLength(0)
  })

  it('get() maps the link status, and an unknown id to nothing', async () => {
    const app = build()
    const { id } = await start(app, 'get-1')
    expect(await status(app, id)).toEqual({
      id,
      reference: 'get-1',
      state: 'pending',
      amount: 25000,
      currency: 'INR',
    })
    for (const [raw, state] of [
      ['paid', 'paid'],
      ['expired', 'expired'],
      ['cancelled', 'cancelled'],
      ['partially_paid', 'pending'],
    ] as const) {
      row(links, id).status = raw
      expect(await status(app, id)).toMatchObject({ state })
    }
    expect(await status(app, 'plink_nope')).toEqual({ missing: true })
  })

  it('refund() refunds the captured payment of a paid link, all of it or a part', async () => {
    const app = build()
    const { id } = await start(app, 'ref-1')
    expect((await post(app, `/fines/refund/${id}`)).status).toBe(500) // not paid
    Object.assign(row(links, id), {
      status: 'paid',
      payments: [{ payment_id: 'pay_1', status: 'captured', amount: 25000 }],
    })
    requests.length = 0
    const res = await post(app, `/fines/refund/${id}?amount=10000`)
    expect(await res.json()).toEqual({
      id: 'rfnd_1',
      state: 'succeeded',
      amount: 10000,
      currency: 'INR',
    })
    expect(requests.find((r) => r.path === '/v1/payments/pay_1/refund')?.body).toEqual({
      amount: 10000,
    })
    expect((await post(app, `/fines/refund/${id}`)).status).toBe(500) // already refunded
  })

  it('an invalid refund amount never reaches Razorpay', async () => {
    const app = build()
    const { id } = await start(app, 'ref-2')
    requests.length = 0
    expect((await post(app, `/fines/refund/${id}?amount=0.5`)).status).toBe(500)
    expect(requests).toHaveLength(0)
  })

  it('a refused request is a RazorpayError carrying status and code', () => {
    const error = new RazorpayError('x', 429, 'BAD_REQUEST_ERROR', true)
    expect([error.status, error.code, error.retryable]).toEqual([429, 'BAD_REQUEST_ERROR', true])
  })
})

describe('the webhook route', () => {
  beforeEach(() => {
    heard.length = 0
  })

  it('payment_link.paid emits PaymentSucceeded', async () => {
    const app = build()
    expect((await send(app, linkEvent('payment_link.paid', entity))).ok).toBe(true)
    await settle(1)
    expect(heard).toEqual([
      {
        name: 'succeeded',
        data: {
          paymentId: 'plink_9',
          reference: 'fine-9',
          amount: 5000,
          currency: 'INR',
          provider: 'razorpay',
        },
      },
    ])
  })

  it('expired and cancelled links emit PaymentFailed with the reason', async () => {
    const app = build()
    await send(app, linkEvent('payment_link.expired', { ...entity, status: 'expired' }))
    await send(app, linkEvent('payment_link.cancelled', { ...entity, status: 'cancelled' }))
    await settle(2)
    expect(heard.map((h) => (h.data as { reason: string }).reason).sort()).toEqual([
      'cancelled',
      'expired',
    ])
  })

  it('refund.processed finds the link of the payment and emits PaymentRefunded', async () => {
    const app = build()
    links.set('plink_r', {
      ...entity,
      id: 'plink_r',
      reference_id: 'fine-r',
      payments: [{ payment_id: 'pay_r', status: 'captured' }],
    })
    const refund = {
      id: 'rfnd_9',
      amount: 1200,
      currency: 'INR',
      payment_id: 'pay_r',
      status: 'processed',
    }
    expect(
      (await send(app, { event: 'refund.processed', payload: { refund: { entity: refund } } })).ok,
    ).toBe(true)
    await settle(1)
    expect(heard).toEqual([
      {
        name: 'refunded',
        data: {
          paymentId: 'plink_r',
          reference: 'fine-r',
          amount: 1200,
          currency: 'INR',
          provider: 'razorpay',
        },
      },
    ])
  })

  it('a refund of a payment not made through a link, and events it does not use, are acknowledged and ignored', async () => {
    const app = build()
    const refund = {
      id: 'rfnd_a',
      amount: 1,
      currency: 'INR',
      payment_id: 'pay_unknown',
      status: 'processed',
    }
    expect(
      (await send(app, { event: 'refund.processed', payload: { refund: { entity: refund } } })).ok,
    ).toBe(true)
    expect(
      (
        await send(app, {
          event: 'payment.failed',
          payload: { payment: { entity: { id: 'pay_f' } } },
        })
      ).ok,
    ).toBe(true)
    await Bun.sleep(50)
    expect(heard).toEqual([])
  })

  it('the same Razorpay event id again is refused, so it emits once', async () => {
    const app = build()
    expect((await send(app, linkEvent('payment_link.paid', entity), { id: 'evt-same' })).ok).toBe(
      true,
    )
    expect(
      (await send(app, linkEvent('payment_link.paid', entity), { id: 'evt-same' })).status,
    ).toBe(401)
    await Bun.sleep(50)
    expect(heard).toHaveLength(1)
  })

  it('refuses a forged signature and a missing one', async () => {
    const app = build()
    expect(
      (await send(app, linkEvent('payment_link.paid', entity), { secret: 'other' })).status,
    ).toBe(401)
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

  it('a failing lookup answers an error so Razorpay retries with the same event id', async () => {
    const app = build({ apiBase: 'http://localhost:1' })
    const refund = {
      id: 'rfnd_x',
      amount: 5,
      currency: 'INR',
      payment_id: 'pay_r',
      status: 'processed',
    }
    const event = { event: 'refund.processed', payload: { refund: { entity: refund } } }
    expect((await send(app, event, { id: 'evt-retry' })).status).toBeGreaterThanOrEqual(500)
    // the failed delivery was released: the retry is not taken for a replay
    expect((await send(app, event, { id: 'evt-retry' })).status).toBeGreaterThanOrEqual(500)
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
