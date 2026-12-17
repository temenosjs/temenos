// ADR-123: overload protection. A service takes at most `concurrency` messages at once, stops
// taking messages while its database does not answer (instead of dead-lettering them), and a
// call to another service gets no more time than the request it is made for.
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import {
  Broker,
  createApp,
  Database,
  type DatabaseProvider,
  emit,
  event,
  on,
  routes,
  t,
} from '../src'
import { BROKER } from '../src/events/broker'
import { service } from '../src/services'
import { forgetService } from '../src/services/registry'
import { memoryBroker, testApp, testSystem } from '../src/testing'

const BookReturned = event('overload-test.book-returned', t.Object({ loanId: t.String() }), {
  version: 1,
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const stops: Array<() => Promise<void> | void> = []
const saved = { ...BROKER }
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  Object.assign(BROKER, saved)
  forgetService('catalog')
})

function fakeDatabase(state: { down: boolean }): DatabaseProvider {
  return {
    client: {},
    transaction: (fn) => fn({}),
    ping: async () => {
      if (state.down) throw new Error('connection refused')
    },
  }
}

function system(options: { concurrency?: number; db?: { down: boolean } } = {}) {
  const broker = memoryBroker()
  const db = options.db ?? { down: false }
  let running = 0
  let most = 0
  let handled = 0
  let failing = false
  const loans = testApp(
    createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
      routes('/loans', { public: true }).post('/:id/return', ({ params }) => {
        emit(BookReturned, { loanId: params.id })
        return 'ok'
      }),
    ),
    { overrides: [[Broker, broker]] },
  )
  const fines = testApp(
    createApp({
      service: {
        name: 'fines',
        ...(options.concurrency ? { concurrency: options.concurrency } : {}),
      },
      logger: { level: 'silent' },
    }).use(
      on(BookReturned, async function settleFine() {
        if (failing) throw new Error('could not reach the database')
        running++
        most = Math.max(most, running)
        await sleep(20)
        running--
        handled++
      }),
    ),
    {
      overrides: [
        [Broker, broker],
        [Database, fakeDatabase(db)],
      ],
    },
  )
  stops.push(
    () => loans.stop(),
    () => fines.stop(),
  )
  return {
    broker,
    db,
    stats: () => ({ most, handled }),
    fail: (on: boolean) => {
      failing = on
    },
    async returnBooks(n: number) {
      await fines.ready()
      for (let i = 0; i < n; i++) await loans.request(`/loans/l${i}/return`, { method: 'POST' })
      await loans.events.flush()
    },
    settle: async () => {
      await broker.settle()
      await fines.events.flush()
    },
  }
}

describe('message concurrency', () => {
  it('handles at most `concurrency` messages at once on an instance', async () => {
    const s = system({ concurrency: 2 })
    await s.returnBooks(8)
    await s.settle()
    expect(s.stats()).toEqual({ most: 2, handled: 8 })
  })

  it('defaults to 5, and refuses a bad number', async () => {
    const s = system()
    await s.returnBooks(12)
    await s.settle()
    expect(s.stats().most).toBe(5)
    expect(() => createApp({ service: { name: 'fines', concurrency: 0 } })).toThrow(/concurrency/)
  })
})

describe('the database down', () => {
  it('pauses message handling instead of sending messages to the dead-letter queue', async () => {
    Object.assign(BROKER, { pauseCheckMs: 20, pausedRetryMs: 10, backoffBaseMs: 5 })
    const s = system({ db: { down: false } })
    s.db.down = true
    s.fail(true)
    await s.returnBooks(3)
    // far past the 5 attempts that would dead-letter a failing message
    await sleep(300)
    expect(await s.broker.deadLetters.count()).toBe(0)
    s.db.down = false
    s.fail(false)
    for (let i = 0; i < 20 && s.stats().handled < 3; i++) {
      await sleep(25)
      await s.settle()
    }
    expect(s.stats().handled).toBe(3)
    expect(await s.broker.deadLetters.count()).toBe(0)
  })

  it('says so when a message hangs on a database that does not answer, and when it is back', async () => {
    Object.assign(BROKER, { stalledMs: 30, pingTimeoutMs: 20 })
    const spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const broker = memoryBroker()
      const db = { down: true }
      let release: () => void = () => undefined
      const hung = new Promise<void>((resolve) => {
        release = resolve
      })
      const loans = testApp(
        createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
          routes('/loans', { public: true }).post('/:id/return', ({ params }) => {
            emit(BookReturned, { loanId: params.id })
            return 'ok'
          }),
        ),
        { overrides: [[Broker, broker]] },
      )
      const fines = testApp(
        createApp({ service: { name: 'fines' }, logger: { level: 'info' } }).use(
          on(BookReturned, async function settleFine() {
            await hung // a paused database: the query neither answers nor fails
          }),
        ),
        {
          overrides: [
            [Broker, broker],
            [Database, fakeDatabase(db)],
          ],
        },
      )
      stops.push(
        () => loans.stop(),
        () => fines.stop(),
      )
      await fines.ready()
      await loans.request('/loans/l1/return', { method: 'POST' })
      await loans.events.flush()
      const messages = () =>
        spy.mock.calls
          .map((c: unknown[]) => String(c[0]))
          .flatMap((text) => text.split('\n'))
          .filter((line) => line.startsWith('{'))
          .map((line) => (JSON.parse(line) as { msg: string }).msg)
      for (let i = 0; i < 40 && !messages().some((m) => m.includes('does not answer')); i++)
        await sleep(10)
      expect(messages()).toContain('the database does not answer: messages wait until it does')
      db.down = false
      release()
      for (let i = 0; i < 40 && !messages().some((m) => m.includes('answers again')); i++)
        await sleep(10)
      expect(messages()).toContain('the database answers again: messages are handled')
    } finally {
      for (const stop of stops.splice(0)) await stop()
      spy.mockRestore()
    }
  })

  it('still dead-letters a message that fails while the database answers', async () => {
    Object.assign(BROKER, { backoffBaseMs: 1, backoffCapMs: 2 })
    const s = system()
    s.fail(true)
    await s.returnBooks(1)
    await s.settle()
    expect(await s.broker.deadLetters.count()).toBe(1)
  })
})

function catalogApp() {
  return createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } }).use(
    routes('/internal/copies', { internal: true }).get('/', async ({ request }) => {
      const budget = request.headers.get('x-timeout-ms')
      await sleep(400)
      return { budget: budget === null ? null : Number(budget) }
    }),
  )
}
type CatalogApp = ReturnType<typeof catalogApp>
const catalog = service<CatalogApp>('catalog', { timeout: '3s', breaker: false })
const quickCalls: Array<{ status: number; tookMs: number }> = []

function loansApp() {
  return createApp({ service: { name: 'lending' }, logger: { level: 'silent' } }).use(
    routes('/lending', { public: true })
      .get(
        '/quick',
        async () => {
          const started = Date.now()
          const { error } = await catalog.internal.copies.get()
          quickCalls.push({ status: error?.status ?? 200, tookMs: Date.now() - started })
          return 'done'
        },
        { timeout: '150ms' },
      )
      .get('/', async () => {
        const { data } = await catalog.internal.copies.get()
        return data
      }),
  )
}

describe('call deadlines', () => {
  it("a call gets no more time than the caller's request, and the callee is told", async () => {
    const s = testSystem({ catalog: catalogApp(), lending: loansApp() })
    stops.push(() => s.stop())
    await s.ready()
    const started = Date.now()
    const res = await s.lending.client.lending.quick.get()
    // the route answers at its 150 ms deadline: a 408, or its own answer if the cut call returned first
    expect([200, 408]).toContain(res.status)
    expect(Date.now() - started).toBeLessThan(1000)
    // and the call inside it stopped at that deadline too, not at its 3 s timeout: a 504 when the
    // caller cut it, or the callee's own 408 when the budget it was told ran out first
    for (let i = 0; i < 20 && quickCalls.length === 0; i++) await sleep(25)
    expect([504, 408]).toContain(quickCalls[0]?.status ?? 0)
    expect(quickCalls[0]?.tookMs).toBeLessThan(350)
  })

  it('passes the time left as x-timeout-ms, under the default 30 s', async () => {
    const s = testSystem({ catalog: catalogApp(), lending: loansApp() })
    stops.push(() => s.stop())
    await s.ready()
    const res = await s.lending.client.lending.get()
    expect(res.data?.budget).toBeGreaterThan(29_000)
    expect(res.data?.budget).toBeLessThanOrEqual(30_000)
  })
})
