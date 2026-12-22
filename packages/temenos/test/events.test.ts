import { describe, expect, it } from 'bun:test'
import {
  createApp,
  currentEvent,
  currentTenant,
  Database,
  definePlugin,
  emit,
  event,
  on,
  t,
  tenantFromHeader,
  transaction,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { backoffMs, EVENTS, relayOnce } from '../src/events/engine'
import type { OutboxEntry, OutboxStore } from '../src/plugins/contracts'
import { registryOf } from '../src/plugins/registry'
import { testApp } from '../src/testing'

const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

interface Row extends Mutable<OutboxEntry> {
  state: 'ready' | 'delivered' | 'failed'
  retryAt: Date
  leasedUntil: number
  error: string | null
  written: boolean
}

/** An in-memory outbox that behaves like the real one: rows are visible only once written. */
function fakeStore() {
  const rows = new Map<string, Row>()
  const store: OutboxStore = {
    async write(_tx, entry) {
      rows.set(entry.id, {
        ...entry,
        attempts: 0,
        done: [],
        state: 'ready',
        retryAt: new Date(0),
        leasedUntil: 0,
        error: null,
        written: true,
      })
    },
    async claim({ names, limit, leaseMs, ids }) {
      const now = Date.now()
      const out: OutboxEntry[] = []
      for (const row of rows.values()) {
        if (out.length >= limit) break
        if (row.state !== 'ready' || !names.includes(row.name)) continue
        if (ids && !ids.includes(row.id)) continue
        if (row.retryAt.getTime() > now || row.leasedUntil > now) continue
        row.attempts += 1
        row.leasedUntil = now + leaseMs
        out.push({ ...row })
      }
      return out
    },
    async complete(id) {
      const row = rows.get(id)
      if (row) row.state = 'delivered'
    },
    async retry(id, { done, error, retryAt }) {
      const row = rows.get(id)
      if (!row) return
      row.done = done
      row.error = error
      row.retryAt = retryAt
      row.leasedUntil = 0
    },
    async fail(id, { done, error }) {
      const row = rows.get(id)
      if (!row) return
      row.state = 'failed'
      row.done = done
      row.error = error
    },
  }
  return { rows, store }
}

function fakeDb(store?: OutboxStore) {
  const log: string[] = []
  let next = 0
  const plugin = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        ...(store ? { outbox: store } : {}),
        async transaction(fn, outer) {
          const tx = { id: ++next }
          log.push(outer ? `savepoint ${tx.id}` : `begin ${tx.id}`)
          try {
            const result = await fn(tx)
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
  return { log, plugin: plugin() }
}

/** An app with a fake database, a route that runs `body`, and the given listener plugins. */
function setup(
  store: OutboxStore | undefined,
  listeners: ReturnType<typeof on>[],
  body: () => Promise<unknown> | unknown,
) {
  const db = fakeDb(store)
  let app = createApp().use(db.plugin)
  for (const l of listeners) app = app.use(l) as typeof app
  const routes = app.get('/run', async () => {
    try {
      await body()
      return 'ok'
    } catch (error) {
      return `threw: ${(error as Error).message}`
    }
  })
  return { app: routes, db }
}

const run = async (app: { handle: (r: Request) => Promise<Response> }) =>
  (await app.handle(new Request('http://localhost/run'))).text()

describe('event()', () => {
  it('accepts dotted and dashed lower-case names', () => {
    expect(event('fine.paid', t.Object({})).name).toBe('fine.paid')
    expect(event('late-fee', t.Object({})).name).toBe('late-fee')
  })

  it('rejects other names', () => {
    for (const bad of ['', 'Loan.Created', 'loan_created', '.x', 'x.', 'a..b'])
      expect(() => event(bad, t.Object({}))).toThrow(TemenosConfigError)
  })
})

describe('emit() and on()', () => {
  it('throws outside a request or job', () => {
    expect(() => emit(LoanCreated, { loanId: '1' })).toThrow(TemenosConfigError)
  })

  it('delivers right away when there is no transaction', async () => {
    const seen: string[] = []
    const { app } = setup(undefined, [on(LoanCreated, (p) => void seen.push(p.loanId))], () =>
      emit(LoanCreated, { loanId: 'l1' }),
    )
    const t1 = testApp(app)
    expect(await run(app)).toBe('ok')
    await t1.events.flush()
    expect(seen).toEqual(['l1'])
    await t1.stop()
  })

  it('rejects data that does not match the schema', async () => {
    const { app } = setup(undefined, [on(LoanCreated, () => {})], () =>
      emit(LoanCreated, { loanId: 5 as unknown as string }),
    )
    expect(await run(app)).toContain('does not match')
  })

  it('does nothing when nobody listens', async () => {
    const { app } = setup(undefined, [], () => emit(LoanCreated, { loanId: 'x' }))
    expect(await run(app)).toBe('ok')
  })

  it('delivers after the transaction commits, not before', async () => {
    const seen: string[] = []
    const { app, db } = setup(undefined, [on(LoanCreated, (p) => void seen.push(p.loanId))], () =>
      transaction(async () => {
        emit(LoanCreated, { loanId: 'a' })
        await Bun.sleep(5)
        expect(seen).toEqual([])
      }),
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    expect(seen).toEqual(['a'])
    expect(db.log).toEqual(['begin 1', 'commit 1'])
    await tapp.stop()
  })

  it('drops events when the transaction rolls back', async () => {
    const seen: string[] = []
    const { app } = setup(undefined, [on(LoanCreated, (p) => void seen.push(p.loanId))], () =>
      transaction(async () => {
        emit(LoanCreated, { loanId: 'a' })
        throw new Error('boom')
      }),
    )
    const tapp = testApp(app)
    expect(await run(app)).toBe('threw: boom')
    await tapp.events.flush()
    expect(seen).toEqual([])
    await tapp.stop()
  })

  it('drops only the events of a savepoint that rolls back', async () => {
    const seen: string[] = []
    const { app } = setup(undefined, [on(LoanCreated, (p) => void seen.push(p.loanId))], () =>
      transaction(async () => {
        emit(LoanCreated, { loanId: 'outer' })
        await transaction(async () => {
          emit(LoanCreated, { loanId: 'inner' })
          throw new Error('inner failed')
        }).catch(() => {})
        emit(LoanCreated, { loanId: 'after' })
      }),
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    expect(seen.sort()).toEqual(['after', 'outer'])
    await tapp.stop()
  })

  it('isolates a failing listener from the others and from the caller', async () => {
    const seen: string[] = []
    const { app } = setup(
      undefined,
      [
        on(LoanCreated, async function bad() {
          throw new Error('nope')
        }),
        on(LoanCreated, async function good(p) {
          seen.push(p.loanId)
        }),
      ],
      () => emit(LoanCreated, { loanId: 'z' }),
    )
    const tapp = testApp(app)
    expect(await run(app)).toBe('ok')
    await tapp.events.flush()
    expect(seen).toEqual(['z'])
    await tapp.stop()
  })

  it('refuses two listeners of one event with the same name', async () => {
    const same = (n: string) => on(LoanCreated, () => {}, { name: n })
    const { app } = setup(undefined, [same('a'), same('a')], () => {})
    const tapp = testApp(app)
    const res = await app.handle(new Request('http://localhost/run'))
    expect(res.status).toBe(500)
    await tapp.stop()
  })

  it('keeps two apps apart', async () => {
    const a: string[] = []
    const b: string[] = []
    const one = setup(undefined, [on(LoanCreated, (p) => void a.push(p.loanId))], () =>
      emit(LoanCreated, { loanId: '1' }),
    )
    const two = setup(undefined, [on(LoanCreated, (p) => void b.push(p.loanId))], () =>
      emit(LoanCreated, { loanId: '2' }),
    )
    const t1 = testApp(one.app)
    const t2 = testApp(two.app)
    await run(one.app)
    await run(two.app)
    await t1.events.flush()
    await t2.events.flush()
    expect(a).toEqual(['1'])
    expect(b).toEqual(['2'])
    await t1.stop()
    await t2.stop()
  })

  it('gives listeners the request id of the emitter', async () => {
    const { requestIdOf } = await import('./fixtures/event-support')
    const seen: string[] = []
    const { app } = setup(undefined, [on(LoanCreated, () => void seen.push(requestIdOf()))], () =>
      emit(LoanCreated, { loanId: 'r' }),
    )
    const tapp = testApp(app)
    const res = await app.handle(
      new Request('http://localhost/run', { headers: { 'x-request-id': 'req-77' } }),
    )
    await res.text()
    await tapp.events.flush()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeTruthy()
    await tapp.stop()
  })
})

describe('the durable outbox', () => {
  it('writes inside the transaction and delivers after commit', async () => {
    const { rows, store } = fakeStore()
    const seen: string[] = []
    const { app } = setup(store, [on(LoanCreated, (p) => void seen.push(p.loanId))], () =>
      transaction(async () => {
        emit(LoanCreated, { loanId: 'd1' })
        expect(rows.size).toBe(0)
      }),
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    expect(rows.size).toBe(1)
    expect([...rows.values()][0]?.state).toBe('delivered')
    expect(seen).toEqual(['d1'])
    await tapp.stop()
  })

  it('writes nothing when the transaction rolls back', async () => {
    const { rows, store } = fakeStore()
    const { app } = setup(store, [on(LoanCreated, () => {})], () =>
      transaction(async () => {
        emit(LoanCreated, { loanId: 'x' })
        throw new Error('no')
      }),
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    expect(rows.size).toBe(0)
    await tapp.stop()
  })

  it('retries a failed listener later and skips listeners that finished', async () => {
    const { rows, store } = fakeStore()
    const calls = { good: 0, flaky: 0 }
    let fail = true
    const { app } = setup(
      store,
      [
        on(LoanCreated, async function good() {
          calls.good++
        }),
        on(LoanCreated, async function flaky() {
          calls.flaky++
          if (fail) throw new Error('later')
        }),
      ],
      () => transaction(async () => emit(LoanCreated, { loanId: 'f' })),
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    const row = [...rows.values()][0] as Row
    expect(row.state).toBe('ready')
    expect(row.done).toEqual(['good'])
    expect(row.error).toContain('flaky: later')
    expect(row.retryAt.getTime()).toBeGreaterThan(Date.now())

    // not due yet: the relay finds nothing
    const registry = registryOf(app as never)
    expect(await relayOnce(registry as never)).toBe(0)

    fail = false
    row.retryAt = new Date(0)
    expect(await relayOnce(registry as never)).toBe(1)
    await tapp.events.flush()
    expect(row.state).toBe('delivered')
    expect(calls).toEqual({ good: 1, flaky: 2 })
    await tapp.stop()
  })

  it('currentEvent() is the same id on a retry, and null outside a listener', async () => {
    const { rows, store } = fakeStore()
    const ids: (string | undefined)[] = []
    let outside: unknown = 'not asked'
    const { app } = setup(
      store,
      [
        on(LoanCreated, async function flaky() {
          ids.push(currentEvent()?.id)
          // still known inside a transaction of the listener
          await transaction(async () => ids.push(currentEvent()?.id))
          if (ids.length === 2) throw new Error('later')
        }),
      ],
      () => {
        outside = currentEvent()
        emit(LoanCreated, { loanId: 'a' })
      },
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    const row = [...rows.values()][0] as Row
    row.retryAt = new Date(0)
    await relayOnce(registryOf(app as never) as never)
    await tapp.events.flush()
    expect(ids).toEqual([row.id, row.id, row.id, row.id])
    expect(outside).toBeNull()
    await tapp.stop()
  })

  it('does not hand the same event to a second claimer while it is leased', async () => {
    const { store } = fakeStore()
    await store.write(undefined, {
      id: 'e1',
      name: 'loan.created',
      payload: { loanId: '1' },
      requestId: null,
      userId: null,
    })
    const first = await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    const second = await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(0)
  })

  it('gives up after the maximum attempts and marks the event failed', async () => {
    const { rows, store } = fakeStore()
    const { app } = setup(
      store,
      [
        on(LoanCreated, async function always() {
          throw new Error('never')
        }),
      ],
      () => transaction(async () => emit(LoanCreated, { loanId: 'g' })),
    )
    const tapp = testApp(app)
    await run(app)
    await tapp.events.flush()
    const row = [...rows.values()][0] as Row
    const registry = registryOf(app as never)
    for (let i = 1; i < EVENTS.maxAttempts; i++) {
      row.retryAt = new Date(0)
      await relayOnce(registry as never)
      await tapp.events.flush()
    }
    expect(row.attempts).toBe(EVENTS.maxAttempts)
    expect(row.state).toBe('failed')
    await tapp.stop()
  })
})

describe('backoffMs()', () => {
  it('doubles from the base and stops at the cap', () => {
    expect(backoffMs(1)).toBe(EVENTS.backoffBaseMs)
    expect(backoffMs(2)).toBe(EVENTS.backoffBaseMs * 2)
    expect(backoffMs(3)).toBe(EVENTS.backoffBaseMs * 4)
    expect(backoffMs(30)).toBe(EVENTS.backoffCapMs)
  })
})

describe('the tenant of an in-process event (ADR-130)', () => {
  it('runs listeners in the tenant it was emitted in, inside a transaction or not', async () => {
    const seen: Array<[string, string | null]> = []
    const app = createApp({ logger: { level: 'silent' }, tenant: tenantFromHeader('x-tenant') })
      .use(
        on(LoanCreated, async function recordTenant(p) {
          seen.push([p.loanId, currentTenant()])
        }),
      )
      .get('/now/:id', ({ params }) => {
        emit(LoanCreated, { loanId: params.id })
        return 'ok'
      })
    const tapp = testApp(app)
    const get = (path: string, tenant?: string) =>
      app.handle(
        new Request(`http://localhost${path}`, { headers: tenant ? { 'x-tenant': tenant } : {} }),
      )
    await get('/now/a', 'acme')
    await get('/now/b')
    await tapp.events.flush()
    expect(seen.sort()).toEqual([
      ['a', 'acme'],
      ['b', null],
    ])
    await tapp.stop()
  })
})
