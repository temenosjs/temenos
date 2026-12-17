import { afterEach, describe, expect, it } from 'bun:test'
import { Broker, createApp, Database, definePlugin, emit, event, on, t, transaction } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import {
  BROKER,
  brokerBackoffMs,
  METRICS_READ_TIMEOUT_MS,
  PUBLISH_EVENT,
} from '../src/events/broker'
import { relayOnce, settleEvents } from '../src/events/engine'
import type { InboxStore, OutboxEntry, OutboxStore } from '../src/plugins/contracts'
import { getProvider, registryOf } from '../src/plugins/registry'
import { memoryBroker, testApp } from '../src/testing'
import { brokerContract } from '../src/testing/contracts'

// The events of a system's contracts package: versioned, so they cross services
const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String() }),
  { version: 1 },
)
// a module-internal event of the same app
const ShelfChecked = event('shelf.checked', t.Object({ shelf: t.String() }))

brokerContract('memory', () => ({ provider: memoryBroker() }))

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** An outbox, inbox and transaction log that behave like the real ones (rows exist once committed). */
function fakeDb(options: { outbox?: boolean; inbox?: boolean } = {}) {
  const rows = new Map<string, Mutable<OutboxEntry> & { state: string; retryAt: number }>()
  const inbox = new Set<string>()
  const log: string[] = []
  let next = 0
  type Tx = { id: number; writes: Array<() => void> }
  const store: OutboxStore = {
    async write(tx, entry) {
      const write = () =>
        rows.set(entry.id, { ...entry, attempts: 0, done: [], state: 'ready', retryAt: 0 })
      if (tx) (tx as Tx).writes.push(write)
      else write()
    },
    async claim({ names, limit, ids }) {
      const out: OutboxEntry[] = []
      for (const row of rows.values()) {
        if (out.length >= limit) break
        if (row.state !== 'ready' || !names.includes(row.name)) continue
        if (ids && !ids.includes(row.id)) continue
        if (row.retryAt > Date.now()) continue
        row.attempts += 1
        row.state = 'leased'
        out.push({ ...row })
      }
      return out
    },
    async complete(id) {
      const row = rows.get(id)
      if (row) row.state = 'delivered'
    },
    async retry(id, { done, retryAt }) {
      const row = rows.get(id)
      if (!row) return
      Object.assign(row, { done, state: 'ready', retryAt: retryAt.getTime() })
    },
    async fail(id) {
      const row = rows.get(id)
      if (row) row.state = 'failed'
    },
    async backlog() {
      const waiting = [...rows.values()].filter((r) => r.state === 'ready' || r.state === 'leased')
      return { pending: waiting.length, oldestAt: waiting.length > 0 ? new Date(0) : null }
    },
  }
  const inboxStore: InboxStore = {
    async record(tx, consumer, id) {
      const key = `${consumer}|${id}`
      if (!tx) throw new Error('the inbox record must be part of the handler transaction')
      if (inbox.has(key)) return false
      ;(tx as Tx).writes.push(() => inbox.add(key))
      return true
    },
    async prune() {
      return 0
    },
  }
  const plugin = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        ...(options.outbox !== false ? { outbox: store } : {}),
        ...(options.inbox !== false ? { inbox: inboxStore } : {}),
        async transaction(fn, outer) {
          const tx: Tx = { id: ++next, writes: [] }
          log.push(outer ? `savepoint ${tx.id}` : `begin ${tx.id}`)
          try {
            const result = await fn(tx)
            if (outer) (outer as Tx).writes.push(...tx.writes)
            else for (const write of tx.writes) write()
            log.push(`commit ${tx.id}`)
            return result
          } catch (error) {
            log.push(`rollback ${tx.id}`)
            throw error
          }
        },
        ping: async () => {},
      }),
  })
  return { rows, inbox, log, plugin: plugin() }
}

/** The loans service: a route that opens a loan inside a transaction, and one that fails after emitting. */
function loansService(broker = memoryBroker(), db = fakeDb()) {
  const app = createApp({
    service: { name: 'loans' },
    logger: { level: 'silent' },
    ops: { metrics: true },
  })
    .use(db.plugin)
    .post('/loans', async ({ query }) => {
      await transaction(async () => {
        emit(LoanOpened, { loanId: query.id ?? 'l-1', memberId: 'm-1' })
        if (query.fail) throw new Error('rolled back')
      })
      return 'ok'
    })
    .post('/outside', () => {
      emit(LoanOpened, { loanId: 'l-out', memberId: 'm-1' })
      return 'ok'
    })
  return { app, broker, db, test: testApp(app, { overrides: [[Broker, broker]] }) }
}

/** The notifications service: listens to LoanOpened with a listener that can be made to fail. */
function notificationsService(
  broker: ReturnType<typeof memoryBroker>,
  db = fakeDb(),
  behaviour: { failTimes?: number; always?: boolean } = {},
) {
  const seen: { loanId: string; user: string | undefined }[] = []
  let failures = 0
  const listener = on(LoanOpened, async function sendLoanNotice(payload) {
    if (behaviour.always || failures < (behaviour.failTimes ?? 0)) {
      failures++
      throw new Error('mail server down')
    }
    seen.push({ loanId: payload.loanId, user: undefined })
  })
  const app = createApp({
    service: { name: 'notifications' },
    logger: { level: 'silent' },
    ops: { metrics: true },
  })
    .use(db.plugin)
    .use(listener)
    .get('/', () => 'ok')
  const test = testApp(app, { overrides: [[Broker, broker]] })
  return { app, db, seen, test, failures: () => failures }
}

const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

async function system(behaviour: { failTimes?: number; always?: boolean } = {}) {
  const broker = memoryBroker()
  const loans = loansService(broker)
  const notifications = notificationsService(broker, fakeDb(), behaviour)
  stops.push(
    () => loans.test.stop(),
    () => notifications.test.stop(),
  )
  // the first request starts each app: notifications subscribes to loans.loan-opened.v1
  await notifications.test.client.get()
  await notifications.test.events.flush()
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await loans.test.events.flush()
      await broker.settle()
      await notifications.test.events.flush()
    }
  }
  return { broker, loans, notifications, settle }
}

const send = (app: { handle(r: Request): Promise<Response> }, path: string) =>
  app.handle(new Request(`http://localhost${path}`, { method: 'POST' }))

describe('event() version', () => {
  it('accepts whole numbers from 1 and keeps the version', () => {
    expect(LoanOpened.version).toBe(1)
    expect(ShelfChecked.version).toBeUndefined()
    expect(() => event('loans.x', t.Object({}), { version: 0 })).toThrow(TemenosConfigError)
    expect(() => event('loans.x', t.Object({}), { version: 1.5 })).toThrow(TemenosConfigError)
  })
})

describe('event() ordered (ADR-112)', () => {
  it('orders by the first id field, or the field named', () => {
    const a = event('loans.status', t.Object({ status: t.String(), loanId: t.String() }), {
      version: 1,
      ordered: true,
    })
    expect(a.orderKey).toBe('loanId')
    const b = event('loans.status', t.Object({ loanId: t.String(), memberId: t.String() }), {
      version: 1,
      ordered: 'memberId',
    })
    expect(b.orderKey).toBe('memberId')
    expect(LoanOpened.orderKey).toBeUndefined()
  })

  it('refuses an order without a version, a key field, or with a key that is not a scalar', () => {
    const schema = t.Object({ loanId: t.String(), tags: t.Array(t.String()) })
    expect(() => event('loans.x', schema, { ordered: true })).toThrow(/needs a version/)
    expect(() =>
      event('loans.x', t.Object({ status: t.String() }), { version: 1, ordered: true }),
    ).toThrow(/has none/)
    expect(() => event('loans.x', schema, { version: 1, ordered: 'tags' })).toThrow(
      /string or number/,
    )
    expect(() => event('loans.x', schema, { version: 1, ordered: 'nope' })).toThrow(/no such field/)
  })
})

describe('ordered events over a broker (ADR-112)', () => {
  const StatusChanged = event(
    'loans.status-changed',
    t.Object({ loanId: t.String(), status: t.String() }),
    { version: 1, ordered: true },
  )

  async function orderedSystem(failFirst = false) {
    const broker = memoryBroker()
    const loansDb = fakeDb()
    const loans = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
      .use(loansDb.plugin)
      .post('/status', async ({ query }) => {
        await transaction(async () => {
          emit(StatusChanged, { loanId: query.id ?? 'l-1', status: query.status ?? '?' })
        })
        return 'ok'
      })
    const seen: string[] = []
    let failed = !failFirst
    const notifications = createApp({
      service: { name: 'notifications' },
      logger: { level: 'silent' },
    })
      .use(fakeDb().plugin)
      .use(
        on(StatusChanged, async function track({ loanId, status }) {
          if (!failed && status === 'opened') {
            failed = true
            throw new Error('mail server down')
          }
          seen.push(`${loanId}:${status}`)
        }),
      )
      .get('/', () => 'ok')
    const l = testApp(loans, { overrides: [[Broker, broker]] })
    const n = testApp(notifications, { overrides: [[Broker, broker]] })
    stops.push(
      () => l.stop(),
      () => n.stop(),
    )
    await n.client.get()
    await n.events.flush()
    return { broker, loans, loansDb, seen, l, n }
  }

  it('publishes the key and the consumer handles one key in order, a retry holding it back', async () => {
    const { broker, loans, seen, l, n } = await orderedSystem(true)
    for (const status of ['opened', 'renewed', 'returned']) {
      await send(loans, `/status?id=l-1&status=${status}`)
      await l.events.flush()
    }
    await send(loans, '/status?id=l-2&status=opened')
    await l.events.flush()
    expect(broker.published().map((m) => m.key)).toEqual(['l-1', 'l-1', 'l-1', 'l-2'])
    for (let i = 0; i < 20 && seen.length < 4; i++) {
      await broker.settle()
      await n.events.flush()
    }
    expect(seen.filter((s) => s.startsWith('l-1'))).toEqual([
      'l-1:opened',
      'l-1:renewed',
      'l-1:returned',
    ])
    expect(seen).toContain('l-2:opened')
  })

  it('keeps the order of a key through a broker outage: a later message never overtakes', async () => {
    const { broker, loans, loansDb, l } = await orderedSystem()
    broker.down()
    await send(loans, '/status?id=l-1&status=opened')
    await l.events.flush()
    broker.up()
    // the first is waiting in the outbox; the second must not go first
    await send(loans, '/status?id=l-1&status=renewed')
    await send(loans, '/status?id=l-2&status=opened')
    await l.events.flush()
    expect(
      broker.published().map((m) => `${m.key}:${(m.payload as { status: string }).status}`),
    ).toEqual(['l-2:opened'])
    // the relay takes both, oldest first, once they are due
    for (const row of loansDb.rows.values()) row.retryAt = 0
    await relayOnce(registryOf(loans) as never)
    await l.events.flush()
    expect(
      broker
        .published()
        .filter((m) => m.key === 'l-1')
        .map((m) => (m.payload as { status: string }).status),
    ).toEqual(['opened', 'renewed'])
  })
})

describe('versioned events over a broker (ADR-108)', () => {
  it('publishes through the outbox after commit, with the envelope, and the other service handles it', async () => {
    const { broker, loans, notifications, settle } = await system()
    expect(await (await send(loans.app, '/loans?id=l-9')).text()).toBe('ok')
    await settle()
    const [message] = broker.published('loans.loan-opened.v1')
    expect(message).toMatchObject({
      topic: 'loans.loan-opened.v1',
      type: 'loans.loan-opened',
      version: 1,
      source: 'loans',
      payload: { loanId: 'l-9', memberId: 'm-1' },
    })
    expect(message?.requestId).toBeString()
    expect(Date.parse(message?.occurredAt ?? '')).not.toBeNaN()
    // the outbox row is the message: same id, written with the transaction, then delivered
    const row = loans.db.rows.get(message?.id as string)
    expect(row?.name).toBe(PUBLISH_EVENT)
    expect(row?.state).toBe('delivered')
    expect(notifications.seen.map((s) => s.loanId)).toEqual(['l-9'])
    // recorded in the inbox of notifications, in the listener's transaction
    expect([...notifications.db.inbox]).toEqual([`loans.loan-opened:sendLoanNotice|${message?.id}`])
  })

  it('publishes nothing when the transaction rolls back', async () => {
    const { broker, loans, notifications, settle } = await system()
    await send(loans.app, '/loans?fail=1')
    await settle()
    expect(broker.published()).toEqual([])
    expect(loans.db.rows.size).toBe(0)
    expect(notifications.seen).toEqual([])
  })

  it('publishes an event emitted outside a transaction', async () => {
    const { broker, loans, notifications, settle } = await system()
    await send(loans.app, '/outside')
    await settle()
    expect(broker.published().map((m) => (m.payload as { loanId: string }).loanId)).toEqual([
      'l-out',
    ])
    expect(notifications.seen.map((s) => s.loanId)).toEqual(['l-out'])
  })

  it('handles a message delivered twice once (inbox)', async () => {
    const { broker, loans, notifications, settle } = await system()
    await send(loans.app, '/loans?id=l-1')
    await settle()
    const [message] = broker.published()
    // a second delivery of the same message, as after a relay crash outside the de-duplication window
    const again = memoryBroker()
    const notices = notificationsService(again, notifications.db)
    stops.push(() => notices.test.stop())
    await notices.test.client.get()
    await notices.test.events.flush()
    await again.publish(message as never)
    await again.settle()
    await notices.test.events.flush()
    expect(notifications.seen.length + notices.seen.length).toBe(1)
  })

  it('loses nothing while the broker is down: the outbox keeps the message until it is taken', async () => {
    const { broker, loans, notifications, settle } = await system()
    broker.down()
    await send(loans.app, '/loans?id=l-down')
    await settle()
    expect(broker.published()).toEqual([])
    const [row] = [...loans.db.rows.values()]
    expect(row?.state).toBe('ready')
    broker.up()
    // the relay takes it on its next look (it never gives up on a message for the broker)
    for (let i = 0; i < 20 && broker.published().length === 0; i++) {
      if (row) row.retryAt = 0
      await relayOnce(registryOf(loans.app) as never)
    }
    await settle()
    expect(broker.published().length).toBe(1)
    expect(notifications.seen.map((s) => s.loanId)).toEqual(['l-down'])
  })

  it('never gives up on a message for the broker, however many tries fail', async () => {
    const { broker, loans, settle } = await system()
    broker.down()
    await send(loans.app, '/loans?id=l-long')
    await settle()
    const [row] = [...loans.db.rows.values()]
    for (let i = 0; i < 12; i++) {
      if (row) row.retryAt = 0
      await relayOnce(registryOf(loans.app) as never)
    }
    expect(row?.attempts).toBeGreaterThan(8)
    expect(row?.state).toBe('ready')
  })

  it('retries a failing listener with backoff, then succeeds', async () => {
    const { broker, loans, notifications, settle } = await system({ failTimes: 1 })
    await send(loans.app, '/loans?id=l-r')
    await settle()
    expect(notifications.failures()).toBe(1)
    expect(notifications.seen.map((s) => s.loanId)).toEqual(['l-r'])
    expect(await broker.deadLetters.count()).toBe(0)
  })

  it('moves a poison message to the dead-letter queue after the attempts, and it can be retried', async () => {
    const original = BROKER.backoffBaseMs
    ;(BROKER as { backoffBaseMs: number }).backoffBaseMs = 1
    try {
      const behaviour = { always: true }
      const broker = memoryBroker()
      const loans = loansService(broker)
      const notifications = notificationsService(broker, fakeDb(), behaviour)
      stops.push(
        () => loans.test.stop(),
        () => notifications.test.stop(),
      )
      await notifications.test.client.get()
      await notifications.test.events.flush()
      await send(loans.app, '/loans?id=l-poison')
      await loans.test.events.flush()
      await broker.settle()
      expect(notifications.failures()).toBe(BROKER.attempts)
      const [letter] = await broker.deadLetters.list()
      expect(letter?.group).toBe('notifications')
      expect(letter?.attempts).toBe(BROKER.attempts)
      expect(letter?.reason).toContain('sendLoanNotice: mail server down')
      // fixed: retry it from the dead-letter queue
      behaviour.always = false
      expect(await broker.deadLetters.retry(letter?.id as string)).toBe(true)
      await broker.settle()
      expect(notifications.seen.map((s) => s.loanId)).toEqual(['l-poison'])
      expect(await broker.deadLetters.count()).toBe(0)
    } finally {
      ;(BROKER as { backoffBaseMs: number }).backoffBaseMs = original
    }
  })

  it('sends a message whose payload does not match the event straight to the dead-letter queue', async () => {
    const { broker, notifications } = await system()
    await broker.publish({
      id: crypto.randomUUID(),
      topic: 'loans.loan-opened.v1',
      type: 'loans.loan-opened',
      version: 1,
      occurredAt: new Date().toISOString(),
      source: 'loans',
      requestId: null,
      actor: null,
      headers: {},
      payload: { loanId: 42 },
    })
    await broker.settle()
    const [letter] = await broker.deadLetters.list()
    expect(letter?.attempts).toBe(1)
    expect(letter?.reason).toContain('does not match loans.loan-opened v1')
    expect(notifications.seen).toEqual([])
  })

  it('runs the listener as the user the work was done for, with the request id', async () => {
    const broker = memoryBroker()
    const seen: { user: string | undefined; requestId: string }[] = []
    const { currentUser } = await import('../src')
    const { getContext } = await import('../src/context')
    const app = createApp({ service: { name: 'notifications' }, logger: { level: 'silent' } })
      .use(fakeDb().plugin)
      .use(
        on(LoanOpened, async function remember() {
          seen.push({ user: currentUser()?.id, requestId: getContext()?.requestId as string })
        }),
      )
      .get('/', () => 'ok')
    const test = testApp(app, { overrides: [[Broker, broker]] })
    stops.push(() => test.stop())
    await test.client.get()
    await test.events.flush()
    await broker.publish({
      id: crypto.randomUUID(),
      topic: 'loans.loan-opened.v1',
      type: 'loans.loan-opened',
      version: 1,
      occurredAt: new Date().toISOString(),
      source: 'loans',
      requestId: 'req-from-loans',
      actor: 'member-7',
      headers: {},
      payload: { loanId: 'l-1', memberId: 'm-1' },
    })
    await broker.settle()
    expect(seen).toEqual([{ user: 'member-7', requestId: 'req-from-loans' }])
  })

  it('keeps an event in-process when the app has no broker', async () => {
    const seen: string[] = []
    const app = createApp({ logger: { level: 'silent' } })
      .use(
        on(LoanOpened, async ({ loanId }) => {
          seen.push(loanId)
        }),
      )
      .post('/', () => {
        emit(LoanOpened, { loanId: 'l-local', memberId: 'm-1' })
        return 'ok'
      })
    await app.handle(new Request('http://localhost/', { method: 'POST' }))
    await settleEvents(registryOf(app) as never)
    expect(seen).toEqual(['l-local'])
  })

  it('keeps an event without a version in-process even with a broker', async () => {
    const broker = memoryBroker()
    const seen: string[] = []
    const app = createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
      .use(on(ShelfChecked, async ({ shelf }) => void seen.push(shelf)))
      .post('/', () => {
        emit(ShelfChecked, { shelf: 'A1' })
        return 'ok'
      })
    const test = testApp(app, { overrides: [[Broker, broker]] })
    stops.push(() => test.stop())
    await test.client.post()
    await test.events.flush()
    expect(seen).toEqual(['A1'])
    expect(broker.published()).toEqual([])
  })

  it('needs a service name to publish', async () => {
    const broker = memoryBroker()
    const app = createApp({ logger: { level: 'silent' } }).post('/', () => {
      try {
        emit(LoanOpened, { loanId: 'l', memberId: 'm' })
        return 'ok'
      } catch (error) {
        return (error as Error).message
      }
    })
    const test = testApp(app, { overrides: [[Broker, broker]] })
    stops.push(() => test.stop())
    const { data } = await test.client.post()
    expect(String(data)).toContain("createApp({ service: { name: 'loans' } })")
  })

  it('stops taking messages at shutdown', async () => {
    const { broker, loans, notifications, settle } = await system()
    await notifications.test.stop()
    await send(loans.app, '/loans?id=l-after')
    await settle()
    expect(broker.published().length).toBe(1)
    expect(notifications.seen).toEqual([])
  })

  it('reports published, handled and dead-letter counts on /metrics', async () => {
    const { broker, loans, notifications, settle } = await system()
    await send(loans.app, '/loans?id=l-m')
    await settle()
    const loansMetrics = await (
      await loans.app.handle(new Request('http://localhost/metrics'))
    ).text()
    expect(loansMetrics).toContain(
      'temenos_messages_published_total{topic="loans.loan-opened.v1"} 1',
    )
    expect(loansMetrics).toContain('temenos_dead_letters{service="loans"} 0')
    // the outbox backlog (ADR-112): nothing waits once the broker has the message
    expect(loansMetrics).toContain('temenos_outbox_pending 0')
    expect(loansMetrics).toContain('temenos_outbox_lag_seconds 0')
    const handled = await (
      await notifications.app.handle(new Request('http://localhost/metrics'))
    ).text()
    expect(handled).toContain(
      'temenos_messages_handled_total{topic="loans.loan-opened.v1",outcome="ack"} 1',
    )
    expect(handled).toContain('temenos_consumer_pending{topic="loans.loan-opened.v1"} 0')
    expect(handled).toContain('temenos_consumer_lag_seconds{topic="loans.loan-opened.v1"} 0')
    // a message waiting for notifications shows in its backlog
    await notifications.test.stop()
    await send(loans.app, '/loans?id=l-wait')
    await settle()
    expect(
      await broker.backlog({ topic: 'loans.loan-opened.v1', group: 'notifications' }),
    ).toMatchObject({
      pending: 1,
    })
  })

  it('/metrics leaves out what hangs instead of hanging with it (ADR-129)', async () => {
    const { broker, loans, settle } = await system()
    await send(loans.app, '/loans?id=l-h')
    await settle()
    const registry = registryOf(loans.app)
    const outbox = registry && getProvider(registry, Database)?.outbox
    if (!outbox) throw new Error('no outbox')
    const hang = () => new Promise<never>(() => {})
    outbox.backlog = hang
    broker.deadLetters.count = hang
    const started = performance.now()
    const text = await (await loans.app.handle(new Request('http://localhost/metrics'))).text()
    expect(performance.now() - started).toBeLessThan(METRICS_READ_TIMEOUT_MS + 1000)
    expect(text).toContain('temenos_messages_published_total{topic="loans.loan-opened.v1"} 1')
    expect(text).not.toContain('temenos_outbox_pending')
    expect(text).not.toContain('temenos_dead_letters')
  })

  it('doubles the redelivery wait up to a minute', () => {
    expect(brokerBackoffMs(1)).toBe(1000)
    expect(brokerBackoffMs(2)).toBe(2000)
    expect(brokerBackoffMs(4)).toBe(8000)
    expect(brokerBackoffMs(20)).toBe(60_000)
  })
})
