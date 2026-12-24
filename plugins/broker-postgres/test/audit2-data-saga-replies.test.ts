// A live saga across two services on the Postgres broker, with SERVICE_SECRET set: a step is
// answered only by a message a service of the system signed.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { Broker, type BrokerMessage, createApp, defineSaga, emit, event, on, t } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { shutdown } from '../../../packages/temenos/src/elysia/shutdown'
import { settleEvents } from '../../../packages/temenos/src/events/engine'
import { registryOf } from '../../../packages/temenos/src/plugins/registry'
import { brokerPostgres } from '../src'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const probe = new SQL(URL)
const reachable = await probe`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('broker-postgres tests skipped: run `docker compose up -d postgres`')
const schema = `broker_a2_${crypto.randomUUID().slice(0, 8)}`

const PaymentRequested = event(
  'a2s.payment-requested',
  t.Object({ orderId: t.String(), amount: t.Number() }),
  { version: 1 },
)
const PaymentCaptured = event(
  'a2s.payment-captured',
  t.Object({
    orderId: t.String(),
    amount: t.Number(),
    lines: t.Array(t.Object({ sku: t.String(), price: t.Number() })),
  }),
  { version: 1 },
)
const PaymentRefused = event(
  'a2s.payment-refused',
  t.Object({ orderId: t.String(), reason: t.String() }),
  { version: 1 },
)
const Order = t.Object({ orderId: t.String() })
const captured = (orderId: string) => ({
  orderId,
  amount: 12.5,
  lines: [{ sku: 'book-ü', price: 12.5 }],
})

const calls: string[] = []
/** Orders the payments service does not answer yet. */
const held = new Set<string>()

const Checkout = defineSaga('a2s.checkout', { input: Order })
  .step('reserve', {
    run: ({ orderId }) => void calls.push(`reserve ${orderId}`),
    undo: ({ orderId }) => void calls.push(`undo reserve ${orderId}`),
  })
  .step('charge', {
    run: ({ orderId }) => emit(PaymentRequested, { orderId, amount: 12.5 }),
    waitFor: PaymentCaptured,
    failOn: PaymentRefused,
  })
  .step('ship', { run: ({ orderId }) => void calls.push(`ship ${orderId}`) })

const AwaitPayment = defineSaga('a2s.await-payment', { input: Order })
  .step('wait', {
    run: ({ orderId }) => void calls.push(`asked ${orderId}`),
    waitFor: { event: PaymentCaptured, match: (paid, input) => paid.orderId === input.orderId },
  })
  .step('ship', { run: ({ orderId }) => void calls.push(`ship ${orderId}`) })

const plugin = () => brokerPostgres({ url: URL, schema, pollMs: 100 })
const quiet = { logger: { level: 'silent' as const } }

const makeOrders = () =>
  createApp({ ...quiet, service: { name: 'orders' } })
    .use(plugin())
    .use(Checkout)
    .use(AwaitPayment)
    .post('/checkout/:orderId', ({ params }) => Checkout.start({ orderId: params.orderId }))
    .post('/await/:orderId', ({ params }) => AwaitPayment.start({ orderId: params.orderId }))
    .get('/checkout/:id', async ({ params }) => (await Checkout.status(params.id)) ?? {})
    .get('/await/:id', async ({ params }) => (await AwaitPayment.status(params.id)) ?? {})
const makePayments = () =>
  createApp({ ...quiet, service: { name: 'payments' } })
    .use(plugin())
    .use(
      on(PaymentRequested, async ({ orderId }) => {
        while (held.has(orderId)) await Bun.sleep(25)
        emit(PaymentCaptured, captured(orderId))
      }),
    )
    // a payment that arrives by another way than the step's own request
    .post('/capture/:orderId', ({ params }) => {
      emit(PaymentCaptured, captured(params.orderId))
      return 'ok'
    })

let orders: ReturnType<typeof makeOrders>
let payments: ReturnType<typeof makePayments>
/** A writer of the broker that does not hold the system's secret. */
let outsider: Awaited<ReturnType<typeof startProvider<typeof Broker>>>

const call = async (app: { handle(r: Request): Promise<Response> }, method: string, path: string) =>
  (await app.handle(new Request(`http://localhost${path}`, { method }))).text()
const statusOf = async (kind: 'checkout' | 'await', id: string) =>
  JSON.parse(await call(orders, 'GET', `/${kind}/${id}`)) as { status?: string; stepName?: string }
const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return true
    await Bun.sleep(50)
  }
  return false
}

/** Publishes a message as the outsider and waits until the orders service has taken it. */
async function plant(
  definition: { name: string },
  payload: unknown,
  extra: Partial<BrokerMessage> = {},
): Promise<void> {
  const message: BrokerMessage = {
    id: crypto.randomUUID(),
    topic: `${definition.name}.v1`,
    type: definition.name,
    version: 1,
    occurredAt: new Date().toISOString(),
    source: 'payments',
    requestId: null,
    actor: null,
    headers: {},
    payload,
    ...extra,
  }
  await outsider.provider.publish(message)
  const taken = await until(async () => {
    const [row] = (await probe.unsafe(
      `select count(*)::int as n from "${schema}".deliveries where message_id = $1 and dead_at is null`,
      [message.id],
    )) as { n: number }[]
    return row?.n === 0
  })
  expect(taken).toBe(true)
}

/** The signature header of the last message of a topic that a service of the system published. */
async function realSignature(topic: string): Promise<string> {
  const [row] = (await probe.unsafe(
    `select body #>> '{}' as body from "${schema}".messages where topic = $1 order by published_at desc limit 1`,
    [topic],
  )) as { body: string }[]
  let body = JSON.parse(row?.body ?? '{}') as BrokerMessage | string
  if (typeof body === 'string') body = JSON.parse(body) as BrokerMessage
  return String(body.headers?.['temenos-signature'])
}

beforeAll(async () => {
  if (!reachable) return
  process.env.SERVICE_SECRET = 'a-system-secret-of-32-characters!!'
  orders = makeOrders()
  payments = makePayments()
  // the first request starts each app's plugins, and with them its subscriptions
  await call(orders, 'GET', '/checkout/none')
  await call(payments, 'POST', '/capture/warm-up')
  await settleEvents(registryOf(orders) as never)
  await settleEvents(registryOf(payments) as never)
  outsider = await startProvider(plugin(), Broker)
}, 30_000)
afterAll(async () => {
  delete process.env.SERVICE_SECRET
  delete process.env.SAGAS_UNSIGNED_REPLIES_UNTIL
  if (reachable) {
    held.clear()
    await outsider?.stop()
    await shutdown(orders as never, registryOf(orders) as never)
    await shutdown(payments as never, registryOf(payments) as never)
    await probe.unsafe(`drop schema if exists "${schema}" cascade`)
  }
  await probe.close()
}, 30_000)

describe.skipIf(!reachable)('saga step replies on the Postgres broker, with SERVICE_SECRET', () => {
  it('an honest saga runs to the end', async () => {
    const id = await call(orders, 'POST', '/checkout/o-1')
    expect(await until(async () => (await statusOf('checkout', id)).status === 'done')).toBe(true)
    expect(calls).toContain('ship o-1')
    expect(await realSignature('a2s.payment-captured.v1')).toMatch(/^v1\.[\w-]{43}$/)
  }, 30_000)

  it('a message without a valid signature neither completes nor fails a waiting step', async () => {
    held.add('o-2')
    const id = await call(orders, 'POST', '/checkout/o-2')
    expect(await until(async () => (await statusOf('checkout', id)).status === 'waiting')).toBe(
      true,
    )
    const step = `saga:${id}:charge`
    const borrowed = await realSignature('a2s.payment-captured.v1')
    expect(borrowed).toStartWith('v1.')
    // named by the step's request id: unsigned, with a made-up signature, with one taken from another message
    await plant(PaymentCaptured, captured('o-2'), { requestId: step })
    await plant(PaymentCaptured, captured('o-2'), {
      requestId: step,
      headers: { 'temenos-signature': 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    })
    await plant(PaymentCaptured, captured('o-2'), {
      requestId: step,
      headers: { 'temenos-signature': borrowed },
    })
    await plant(PaymentRefused, { orderId: 'o-2', reason: 'card declined' }, { requestId: step })
    await Bun.sleep(300)
    expect(await statusOf('checkout', id)).toMatchObject({ status: 'waiting', stepName: 'charge' })
    expect(calls).not.toContain('ship o-2')
    expect(calls).not.toContain('undo reserve o-2')

    // the real answer still moves it on
    held.delete('o-2')
    expect(await until(async () => (await statusOf('checkout', id)).status === 'done')).toBe(true)
    expect(calls).toContain('ship o-2')
  }, 40_000)

  it('a step found by match is answered by a signed message only', async () => {
    const id = await call(orders, 'POST', '/await/o-3')
    expect(await until(async () => (await statusOf('await', id)).status === 'waiting')).toBe(true)
    await plant(PaymentCaptured, captured('o-3'))
    await plant(PaymentCaptured, captured('o-3'), { requestId: 'anything' })
    await Bun.sleep(300)
    expect((await statusOf('await', id)).status).toBe('waiting')
    expect(calls).not.toContain('ship o-3')

    await call(payments, 'POST', '/capture/o-3')
    expect(await until(async () => (await statusOf('await', id)).status === 'done')).toBe(true)
  }, 40_000)

  it('SAGAS_UNSIGNED_REPLIES_UNTIL lets services of an older version answer for a while', async () => {
    const id = await call(orders, 'POST', '/await/o-4')
    expect(await until(async () => (await statusOf('await', id)).status === 'waiting')).toBe(true)
    process.env.SAGAS_UNSIGNED_REPLIES_UNTIL = new Date(Date.now() - 1000).toISOString()
    await plant(PaymentCaptured, captured('o-4'))
    await Bun.sleep(200)
    expect((await statusOf('await', id)).status).toBe('waiting')
    process.env.SAGAS_UNSIGNED_REPLIES_UNTIL = new Date(Date.now() + 60_000).toISOString()
    await plant(PaymentCaptured, captured('o-4'))
    expect(await until(async () => (await statusOf('await', id)).status === 'done')).toBe(true)
    delete process.env.SAGAS_UNSIGNED_REPLIES_UNTIL
  }, 40_000)
})
