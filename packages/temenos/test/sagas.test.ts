// MICROSERVICES §6.3 / M4: sagas (ADR-114): steps in order, undo in reverse on failure or timeout,
// waits for events, durable state that another instance resumes after a crash.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  Broker,
  command,
  createApp,
  Database,
  definePlugin,
  defineSaga,
  emit,
  event,
  handle,
  send,
  t,
} from '../src'
import { getContext } from '../src/context'
import { TemenosConfigError } from '../src/errors/config-error'
import type { SagaRecord, SagaStore } from '../src/plugins/contracts'
import { SAGAS } from '../src/sagas/runner'
import { serviceSecrets, signServiceToken } from '../src/services/token'
import { memoryBroker, memorySagaStore, testApp } from '../src/testing'

const defaults = { ...SAGAS }
beforeEach(() => {
  SAGAS.backoffBaseMs = 5
  SAGAS.backoffCapMs = 20
})
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  Object.assign(SAGAS, defaults)
  delete process.env.SERVICE_SECRET
})

const Input = t.Object({ memberId: t.String(), bookId: t.String() })

// the copies service's contract: a command and its answers
const ReserveCopy = command('copies.reserve-copy', t.Object({ bookId: t.String() }), {
  owner: 'loans',
  version: 1,
})
const CopyReserved = event(
  'copies.copy-reserved',
  t.Object({ bookId: t.String(), copyId: t.String() }),
  { version: 1 },
)
const CopyUnavailable = event('copies.copy-unavailable', t.Object({ bookId: t.String() }), {
  version: 1,
})

/** A database provider whose only part is the saga store (and a transaction that just runs). */
const sagaDb = (store: SagaStore) =>
  definePlugin({
    name: 'test-saga-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        transaction: (fn) => fn({ tx: true }),
        ping: async () => undefined,
        sagas: store,
      }),
  })

function serve(
  saga: ReturnType<typeof defineSaga>,
  extra?: (app: ReturnType<typeof base>) => unknown,
) {
  const app = base().use(saga)
  extra?.(app)
  app
    .post('/start', async ({ body }) => ({ id: await saga.start(body as never) }))
    .post('/start/:id', async ({ body, params }) => ({
      id: await saga.start(body as never, { id: params.id }),
    }))
    .get('/sagas/:id', async ({ params }) => (await saga.status(params.id)) ?? null)
  return app
}
const base = () => createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })

function start(app: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1] = {}) {
  const test = testApp(app, options)
  stops.push(() => test.stop())
  return test
}

async function run(test: ReturnType<typeof start>, input = { memberId: 'm-1', bookId: 'b-1' }) {
  const response = await test.request('/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  expect(response.status).toBe(201)
  const { id } = (await response.json()) as { id: string }
  await test.events.flush()
  return id
}

async function status(test: ReturnType<typeof start>, id: string): Promise<SagaRecord> {
  return (await (await test.request(`/sagas/${id}`)).json()) as SagaRecord
}

describe('defineSaga()', () => {
  it('runs the steps in order and keeps each result for the next', async () => {
    const seen: unknown[] = []
    const saga = defineSaga('borrow-book', { input: Input })
      .step('check-member', { run: ({ memberId }) => ({ standing: 'good', memberId }) })
      .step('open-loan', {
        run: async ({ bookId }, ctx) => {
          seen.push(ctx.results['check-member'].standing, ctx.key, ctx.attempt)
          return { loanId: `loan-${bookId}` }
        },
      })
    const test = start(serve(saga))
    const id = await run(test)
    const record = await status(test, id)
    expect(record.status).toBe('done')
    expect(record.results).toEqual({
      'check-member': { standing: 'good', memberId: 'm-1' },
      'open-loan': { loanId: 'loan-b-1' },
    })
    expect(seen).toEqual(['good', `${id}:open-loan`, 1])
    expect(record.log.map((l) => `${l.step}:${l.outcome}`)).toEqual([
      'check-member:done',
      'open-loan:done',
      ':done',
    ])
  })

  it('undoes the finished steps in reverse order when a step keeps failing', async () => {
    const calls: string[] = []
    const saga = defineSaga('borrow-book', { input: Input })
      .step('reserve', {
        run: () => {
          calls.push('reserve')
          return { copyId: 'c-1' }
        },
        undo: (_input, copy) => calls.push(`release ${copy.copyId}`),
      })
      .step('charge', {
        run: () => {
          calls.push('charge')
          return { fineId: 'f-1' }
        },
        undo: (_input, fine) => calls.push(`refund ${fine.fineId}`),
      })
      .step('open-loan', {
        retries: 2,
        run: () => {
          calls.push('open')
          throw new Error('loans table is full')
        },
        undo: () => calls.push('never: this step did not finish'),
      })
    const test = start(serve(saga))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'compensated')
    expect(calls).toEqual([
      'reserve',
      'charge',
      'open',
      'open',
      'open',
      'refund f-1',
      'release c-1',
    ])
    const record = await status(test, id)
    expect(record.error).toBe('open-loan: loans table is full')
  })

  it('retries a failing step and carries on when it succeeds', async () => {
    let tries = 0
    const saga = defineSaga('borrow-book', { input: Input }).step('flaky', {
      run: (_input, ctx) => {
        tries++
        if (ctx.attempt < 3) throw new Error('not yet')
        return { ok: true }
      },
    })
    const test = start(serve(saga))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'done')
    expect(tries).toBe(3)
  })

  it('ctx.fail() undoes at once, without more tries', async () => {
    const calls: string[] = []
    const saga = defineSaga('borrow-book', { input: Input })
      .step('reserve', { run: () => 'r', undo: () => calls.push('undo reserve') })
      .step('check', {
        run: (_input, ctx) => {
          calls.push('check')
          ctx.fail('member has unpaid fines')
        },
      })
    const test = start(serve(saga))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'compensated')
    expect(calls).toEqual(['check', 'undo reserve'])
    expect((await status(test, id)).error).toBe('check: member has unpaid fines')
  })

  it('stops as failed for a person when an undo keeps failing', async () => {
    SAGAS.undoAttempts = 2
    const saga = defineSaga('borrow-book', { input: Input })
      .step('reserve', {
        run: () => 'r',
        undo: () => {
          throw new Error('copies service is down')
        },
      })
      .step('check', { run: (_i, ctx) => ctx.fail('no') })
    const test = start(serve(saga))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'failed')
    expect((await status(test, id)).error).toBe('reserve undo: copies service is down')
  })

  it('starts once per id', async () => {
    let runs = 0
    const saga = defineSaga('borrow-book', { input: Input }).step('one', { run: () => ++runs })
    const test = start(serve(saga))
    for (let i = 0; i < 2; i++) {
      const response = await test.request('/start/loan-42', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memberId: 'm', bookId: 'b' }),
      })
      expect(await response.json()).toEqual({ id: 'loan-42' })
      await test.events.flush()
    }
    expect(runs).toBe(1)
  })

  it('checks its name, steps and input', async () => {
    expect(() => defineSaga('Borrow Book', { input: Input })).toThrow(TemenosConfigError)
    const saga = defineSaga('borrow-book', { input: Input }).step('one', { run: () => 1 })
    expect(() => saga.step('one', { run: () => 2 })).toThrow(/already has a step/)
    expect(() => saga.step('two', { run: () => 2, failOn: CopyUnavailable } as never)).toThrow(
      /failOn needs waitFor/,
    )
    const test = start(serve(saga))
    const response = await test.request('/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: 1 }),
    })
    expect(response.status).toBe(500)
  })

  it('refuses start() of a saga the app does not use', async () => {
    const saga = defineSaga('borrow-book', { input: Input }).step('one', { run: () => 1 })
    let error: unknown
    const test = start(
      base().post('/start', async () => {
        try {
          await saga.start({ memberId: 'm', bookId: 'b' })
        } catch (e) {
          error = e
        }
        return 'ok'
      }),
    )
    await test.request('/start', { method: 'POST' })
    expect(String(error)).toContain('.use(BorrowBookSaga)')
  })
})

describe('onDone, onUndone and the request id', () => {
  it('runs onDone with the results once every step finished', async () => {
    const seen: unknown[] = []
    const saga = defineSaga('borrow-book', { input: Input })
      .step('open-loan', { run: () => ({ loanId: 'l-1' }) })
      .onDone((input, results, ctx) => {
        seen.push(input.memberId, results['open-loan'].loanId, ctx.sagaId)
      })
    const test = start(serve(saga))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'done')
    expect(seen).toEqual(['m-1', 'l-1', id])
  })

  it('runs onUndone with the reason, and tries it again when it throws', async () => {
    const seen: string[] = []
    let tries = 0
    const saga = defineSaga('borrow-book', { input: Input })
      .step('reserve', { run: () => ({ copyId: 'c-1' }), undo: () => seen.push('release') })
      .step('charge', { run: (_input, ctx) => ctx.fail('card declined') })
      .onUndone((_input, reason) => {
        tries++
        if (tries === 1) throw new Error('orders table locked')
        seen.push(`cancelled: ${reason}`)
      })
    const test = start(serve(saga))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'compensated')
    expect(seen).toEqual(['release', 'cancelled: charge: card declined'])
    expect(tries).toBe(2)
    expect((await status(test, id)).log.map((l) => `${l.step}:${l.outcome}`)).toContain(
      'onUndone:retry',
    )
  })

  it('refuses a second hook and a hook that is not a function', () => {
    const saga = defineSaga('borrow-book', { input: Input }).step('one', { run: () => 1 })
    expect(() => saga.onDone('nope' as never)).toThrow(TemenosConfigError)
    saga.onDone(() => undefined)
    expect(() => saga.onDone(() => undefined)).toThrow(/already has one/)
  })

  it("runs each step under the starting request's id, so one id finds the whole flow", async () => {
    const ids: string[] = []
    const saga = defineSaga('borrow-book', { input: Input })
      .step('check-member', { run: () => ids.push(getContext()?.requestId ?? '') })
      .step('open-loan', { run: () => ids.push(getContext()?.requestId ?? '') })
    const test = start(serve(saga))
    const response = await test.request('/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'order-42' },
      body: JSON.stringify({ memberId: 'm-1', bookId: 'b-1' }),
    })
    const { id } = (await response.json()) as { id: string }
    await until(async () => (await status(test, id)).status === 'done')
    expect(ids).toEqual([`order-42.saga:${id}:check-member`, `order-42.saga:${id}:open-loan`])
  })
})

describe('steps that wait for an event', () => {
  /** The copies part of the app: answers ReserveCopy with CopyReserved, or CopyUnavailable. */
  const copies = (answer: 'reserved' | 'unavailable' | 'silent') =>
    handle(ReserveCopy, async function reserveCopy({ bookId }) {
      if (answer === 'reserved') emit(CopyReserved, { bookId, copyId: `copy-of-${bookId}` })
      if (answer === 'unavailable') emit(CopyUnavailable, { bookId })
    })

  const borrow = (calls: string[], timeout?: string) =>
    defineSaga('borrow-book', { input: Input, ...(timeout ? { timeout: timeout as '1s' } : {}) })
      .step('check-member', {
        run: () => calls.push('check'),
        undo: () => calls.push('undo check'),
      })
      .step('reserve-copy', {
        run: ({ bookId }) => send(ReserveCopy, { bookId }),
        waitFor: CopyReserved,
        failOn: CopyUnavailable,
        undo: (_input, copy) => calls.push(`release ${copy?.copyId ?? 'nothing'}`),
      })
      .step('open-loan', {
        run: (_input, ctx) => {
          calls.push(`open with ${ctx.results['reserve-copy'].copyId}`)
          return { loanId: 'l-1' }
        },
      })

  it('waits for the event its work emits, and its data is the step result', async () => {
    const calls: string[] = []
    const test = start(serve(borrow(calls), (app) => app.use(copies('reserved'))))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'done')
    expect(calls).toEqual(['check', 'open with copy-of-b-1'])
    expect((await status(test, id)).results['reserve-copy']).toEqual({
      bookId: 'b-1',
      copyId: 'copy-of-b-1',
    })
  })

  it('is not moved on by a request from outside that names its step in x-request-id', async () => {
    const calls: string[] = []
    const test = start(
      serve(borrow(calls), (app) =>
        app
          .use(copies('silent'))
          // any route of the service that emits the event the step waits for
          .post('/returns', () => {
            emit(CopyReserved, { bookId: 'b-9', copyId: 'copy-of-another-book' })
            return { ok: true }
          }),
      ),
    )
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'waiting')
    const outside = await test.request('/returns', {
      method: 'POST',
      headers: { 'x-request-id': `saga:${id}:reserve-copy` },
    })
    expect(outside.status).toBe(201)
    // the id a caller from outside chose is not kept when it names a saga step
    expect(outside.headers.get('x-request-id')).not.toContain('saga:')
    // nor from a gateway: its token vouches for the user, not for the id the visitor sent
    process.env.SERVICE_SECRET = 'a-service-secret-of-at-least-32-characters'
    const edge = signServiceToken(
      { from: 'gateway', to: 'loans', user: null, edge: true },
      serviceSecrets()[0] as Buffer,
    )
    const through = await test.request('/returns', {
      method: 'POST',
      headers: { 'x-request-id': `saga:${id}:reserve-copy`, 'x-service-token': edge },
    })
    expect(through.status).toBe(401)
    await test.events.flush()
    await Bun.sleep(50)
    expect((await status(test, id)).status).toBe('waiting')
    expect(calls).toEqual(['check'])
  })

  it('works across services, over a broker', async () => {
    const broker = memoryBroker()
    const calls: string[] = []
    const loans = start(serve(borrow(calls)), { overrides: [[Broker, broker]] })
    const copiesService = start(
      createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
        copies('reserved'),
      ),
      { overrides: [[Broker, broker]] },
    )
    await copiesService.ready()
    await loans.ready()
    const id = await run(loans)
    await until(async () => {
      await copiesService.events.flush()
      await loans.events.flush()
      return (await status(loans, id)).status === 'done'
    })
    expect(calls).toEqual(['check', 'open with copy-of-b-1'])
  })

  it('undoes the steps before it when failOn arrives', async () => {
    const calls: string[] = []
    const test = start(serve(borrow(calls), (app) => app.use(copies('unavailable'))))
    const id = await run(test)
    await until(async () => (await status(test, id)).status === 'compensated')
    // the reservation was refused, so there is nothing to release
    expect(calls).toEqual(['check', 'undo check'])
    // the refusal's data is in the reason, so the order can say why
    expect((await status(test, id)).error).toBe(
      'reserve-copy: copies.copy-unavailable: {"bookId":"b-1"}',
    )
  })

  it("keeps a refusal's reason: its reason field, or what failOn's reason() makes of it", async () => {
    const StockUnavailable = event(
      'copies.stock-unavailable',
      t.Object({ bookId: t.String(), available: t.Integer(), reason: t.String() }),
      { version: 1 },
    )
    const refuse = handle(ReserveCopy, async function reserveCopy({ bookId }) {
      emit(StockUnavailable, { bookId, available: 0, reason: 'only 0 left' })
    })
    const saga = (reason?: (p: { available: number }) => string) =>
      defineSaga('borrow-book', { input: Input }).step('reserve-copy', {
        run: ({ bookId }) => send(ReserveCopy, { bookId }),
        waitFor: CopyReserved,
        failOn: reason ? { event: StockUnavailable, reason } : StockUnavailable,
      })
    const plain = start(serve(saga(), (app) => app.use(refuse)))
    const first = await run(plain)
    await until(async () => (await status(plain, first)).status === 'compensated')
    expect((await status(plain, first)).error).toBe(
      'reserve-copy: copies.stock-unavailable: only 0 left',
    )
    const mapped = start(
      serve(
        saga((p) => `${p.available} copies left`),
        (app) => app.use(refuse),
      ),
    )
    const second = await run(mapped)
    await until(async () => (await status(mapped, second)).status === 'compensated')
    expect((await status(mapped, second)).error).toBe(
      'reserve-copy: copies.stock-unavailable: 0 copies left',
    )
  })

  it('times out while waiting and undoes the waiting step too', async () => {
    const calls: string[] = []
    const test = start(serve(borrow(calls, '150ms'), (app) => app.use(copies('silent'))))
    const id = await run(test)
    expect((await status(test, id)).status).toBe('waiting')
    await until(async () => (await status(test, id)).status === 'compensated')
    expect(calls).toEqual(['check', 'release nothing', 'undo check'])
    expect((await status(test, id)).error).toBe('timed out')
  })

  it('undoes a step whose reply arrives after the saga already gave up on it', async () => {
    // the other service was down: the saga timed out and undid itself, then the queued
    // command ran and its reply came late. That work happened, so it must be undone too.
    const broker = memoryBroker()
    const calls: string[] = []
    const loans = start(serve(borrow(calls, '150ms')), { overrides: [[Broker, broker]] })
    const copiesService = start(
      createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
        copies('reserved'),
      ),
      { overrides: [[Broker, broker]] },
    )
    await copiesService.ready()
    await loans.ready()
    broker.hold()
    const id = await run(loans)
    await loans.events.flush()
    await until(async () => (await status(loans, id)).status === 'compensated')
    expect(calls).toEqual(['check', 'release nothing', 'undo check'])
    await broker.release()
    await until(async () => {
      await copiesService.events.flush()
      await loans.events.flush()
      return calls.includes('release copy-of-b-1')
    })
    const record = await status(loans, id)
    expect(record.status).toBe('compensated')
    expect(record.log.at(-1)).toMatchObject({ step: 'reserve-copy', outcome: 'undone' })
    // a second copy of the late reply undoes nothing more
    expect(calls.filter((c) => c === 'release copy-of-b-1')).toHaveLength(1)
  })

  it('finds the saga with match when the event comes from other work', async () => {
    const calls: string[] = []
    const saga = defineSaga('borrow-book', { input: Input }).step('reserve-copy', {
      run: () => calls.push('asked'),
      waitFor: { event: CopyReserved, match: (copy, input) => copy.bookId === input.bookId },
    })
    const test = start(
      serve(saga, (app) =>
        app.post('/shelf/:bookId', ({ params }) => {
          emit(CopyReserved, { bookId: params.bookId, copyId: 'c-9' })
          return 'ok'
        }),
      ),
    )
    const id = await run(test)
    expect((await status(test, id)).status).toBe('waiting')
    await test.request('/shelf/b-other', { method: 'POST' })
    await test.events.flush()
    expect((await status(test, id)).status).toBe('waiting')
    await test.request('/shelf/b-1', { method: 'POST' })
    await test.events.flush()
    await until(async () => (await status(test, id)).status === 'done')
    expect((await status(test, id)).results['reserve-copy']).toEqual({
      bookId: 'b-1',
      copyId: 'c-9',
    })
  })
})

describe('steps changed while a run is in flight (a deploy)', () => {
  // the first version of the saga runs, then the app is deployed with other steps: the same
  // store, a new app. Each test acts out that deploy with two apps sharing one saga store.
  const v1 = (calls: string[], timeout?: string) =>
    defineSaga('borrow-book', { input: Input, ...(timeout ? { timeout: timeout as '1s' } : {}) })
      .step('check-member', {
        run: () => calls.push('check'),
        undo: () => calls.push('undo check'),
      })
      .step('reserve-copy', {
        run: ({ bookId }) => send(ReserveCopy, { bookId }),
        waitFor: CopyReserved,
        failOn: CopyUnavailable,
        undo: (_input, copy) => calls.push(`release ${copy?.copyId ?? 'nothing'}`),
      })
      .step('open-loan', {
        run: (_input, ctx) => {
          calls.push(`open with ${ctx.results['reserve-copy'].copyId}`)
          return { loanId: 'l-1' }
        },
      })

  /** The deployed app: answers the copies reply under the request id it is given. */
  const deployed = (
    store: SagaStore,
    saga: ReturnType<typeof defineSaga>,
    reply: 'reserved' | 'unavailable' = 'reserved',
  ) =>
    start(
      serve(saga, (app) => {
        app.use(sagaDb(store)())
        app.post('/reply', () => {
          if (reply === 'reserved') emit(CopyReserved, { bookId: 'b-1', copyId: 'copy-9' })
          else emit(CopyUnavailable, { bookId: 'b-1' })
          return 'ok'
        })
      }),
    )
  // the reply is the copies service's: only a call from inside the system keeps an id that names a step
  const replyAs = (test: ReturnType<typeof start>, requestId: string) => {
    process.env.SERVICE_SECRET = 'a-service-secret-of-at-least-32-characters'
    const [secret] = serviceSecrets()
    const token = signServiceToken({ from: 'copies', to: 'loans', user: null }, secret as Buffer)
    return test.request('/reply', {
      method: 'POST',
      headers: { 'x-request-id': requestId, 'x-service-token': token },
    })
  }

  /** Starts a run on v1 and leaves it waiting for reserve-copy's reply. */
  async function inFlight(store: SagaStore, calls: string[], timeout?: string) {
    const old = start(serve(v1(calls, timeout), (app) => app.use(sagaDb(store)())))
    const id = await run(old)
    await until(async () => (await store.get(id))?.status === 'waiting')
    await old.stop()
    return id
  }

  it('takes the reply of a step whose position moved, and goes on by name', async () => {
    const store = memorySagaStore()
    const calls: string[] = []
    const id = await inFlight(store, calls)
    // v2: check-member is gone, so reserve-copy moved from position 1 to 0
    const v2 = defineSaga('borrow-book', { input: Input })
      .step('reserve-copy', {
        run: ({ bookId }) => send(ReserveCopy, { bookId }),
        waitFor: CopyReserved,
        undo: () => calls.push('release'),
      })
      .step('open-loan', {
        run: (_input, ctx) => {
          calls.push(`open with ${ctx.results['reserve-copy'].copyId}`)
          return { loanId: 'l-1' }
        },
      })
    const test = deployed(store, v2)
    await test.ready()
    await replyAs(test, `order-1.saga:${id}:reserve-copy`)
    await test.events.flush()
    await until(async () => (await store.get(id))?.status === 'done')
    expect(calls).toEqual(['check', 'open with copy-9'])
  })

  it('takes a reply that names a position (a run from before 1.7) after the steps moved', async () => {
    const store = memorySagaStore()
    const calls: string[] = []
    // stored by 1.6: positions only, waiting at position 1 (reserve-copy, its log says)
    await store.insert(undefined, {
      id: 'saga-1',
      name: 'borrow-book',
      status: 'waiting',
      step: 1,
      input: { memberId: 'm-1', bookId: 'b-1' },
      results: { 'check-member': 1 },
      attempts: 0,
      error: null,
      deadline: null,
      wakeAt: null,
      leaseOwner: null,
      version: 4,
      requestId: 'order-1',
      actor: null,
      tenantId: null,
      received: null,
      log: [
        { step: 'check-member', outcome: 'done', at: new Date().toISOString() },
        { step: 'reserve-copy', outcome: 'waiting', at: new Date().toISOString() },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const v2 = defineSaga('borrow-book', { input: Input })
      .step('reserve-copy', {
        run: () => calls.push('asked again'),
        waitFor: CopyReserved,
        undo: () => calls.push('release'),
      })
      .step('open-loan', { run: () => calls.push('open') })
    const test = deployed(store, v2)
    await test.ready()
    await replyAs(test, 'order-1.saga:saga-1:1')
    await test.events.flush()
    await until(async () => (await store.get('saga-1'))?.status === 'done')
    expect(calls).toEqual(['open'])
  })

  it('undoes only the steps that ran when it times out after steps were added', async () => {
    const store = memorySagaStore()
    const calls: string[] = []
    const id = await inFlight(store, calls, '300ms')
    await Bun.sleep(350) // the deploy took longer than the timeout
    // v2 adds charge before reserve-copy: this run never charged, so it must not refund
    const v2 = defineSaga('borrow-book', { input: Input, timeout: '300ms' })
      .step('check-member', {
        run: () => calls.push('check'),
        undo: () => calls.push('undo check'),
      })
      .step('charge', { run: () => calls.push('charge'), undo: () => calls.push('refund') })
      .step('reserve-copy', {
        run: ({ bookId }) => send(ReserveCopy, { bookId }),
        waitFor: CopyReserved,
        undo: (_input, copy) => calls.push(`release ${copy?.copyId ?? 'nothing'}`),
      })
      .step('open-loan', { run: () => calls.push('open') })
    const test = deployed(store, v2)
    await test.ready()
    await until(async () => (await store.get(id))?.status === 'compensated')
    expect(calls).toEqual(['check', 'release nothing', 'undo check'])
  })

  it('undoes a run that waits on a step taken out of the saga, and says so', async () => {
    const store = memorySagaStore()
    const calls: string[] = []
    const id = await inFlight(store, calls)
    // v2: reserve-copy is gone; its reply can never be taken
    const v2 = defineSaga('borrow-book', { input: Input })
      .step('check-member', {
        run: () => calls.push('check'),
        undo: () => calls.push('undo check'),
      })
      .step('open-loan', { run: () => calls.push('open') })
    const test = deployed(store, v2)
    await test.ready()
    await until(async () => (await store.get(id))?.status === 'compensated')
    // check-member is undone; reserve-copy's undo is gone, which the log says
    expect(calls).toEqual(['check', 'undo check'])
    const record = await store.get(id)
    expect(record?.error).toMatch(/reserve-copy' was taken out of the saga/)
    expect(record?.log.map((l) => `${l.step}:${l.outcome}`)).toContain('reserve-copy:failed')
  })

  it('goes on with the next step when the step it was about to run was taken out', async () => {
    const store = memorySagaStore()
    const calls: string[] = []
    await store.insert(undefined, {
      id: 'saga-2',
      name: 'borrow-book',
      status: 'running',
      step: 1,
      stepName: 'notify',
      ran: ['check-member'],
      input: { memberId: 'm-1', bookId: 'b-1' },
      results: { 'check-member': 1 },
      attempts: 2,
      error: 'mail down',
      deadline: null,
      wakeAt: new Date(Date.now() - 1000),
      leaseOwner: null,
      version: 4,
      requestId: 'order-2',
      actor: null,
      tenantId: null,
      received: null,
      log: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const v2 = defineSaga('borrow-book', { input: Input })
      .step('check-member', { run: () => calls.push('check again') })
      .step('open-loan', { run: () => calls.push('open') })
    const test = deployed(store, v2)
    await test.ready()
    await until(async () => (await store.get('saga-2'))?.status === 'done')
    expect(calls).toEqual(['open'])
  })
})

describe('durable sagas', () => {
  const record = (overrides: Partial<SagaRecord>): SagaRecord => ({
    id: 'saga-1',
    name: 'borrow-book',
    status: 'running',
    step: 1,
    input: { memberId: 'm-1', bookId: 'b-1' },
    results: { reserve: 'copy-1' },
    attempts: 0,
    error: null,
    deadline: null,
    wakeAt: new Date(Date.now() - 1000),
    leaseOwner: 'an-instance-that-crashed',
    version: 3,
    requestId: 'req-1',
    actor: null,
    tenantId: null,
    received: null,
    log: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  })

  const steps = (calls: string[]) =>
    defineSaga('borrow-book', { input: Input })
      .step('reserve', { run: () => 'copy-1', undo: (_i, copy) => calls.push(`release ${copy}`) })
      .step('charge', { run: () => calls.push('charge') })
      .step('open-loan', { run: () => calls.push('open') })

  it('another instance resumes a saga whose instance crashed, once its lease ran out', async () => {
    const store = memorySagaStore()
    await store.insert(undefined, record({}))
    const calls: string[] = []
    const test = start(serve(steps(calls), (app) => app.use(sagaDb(store)())))
    await test.ready()
    await until(async () => (await store.get('saga-1'))?.status === 'done')
    // the step it was running runs again (its transaction never committed), then the rest
    expect(calls).toEqual(['charge', 'open'])
  })

  it('leaves a saga alone while another instance holds its lease', async () => {
    const store = memorySagaStore()
    await store.insert(undefined, record({ wakeAt: new Date(Date.now() + 60_000) }))
    const calls: string[] = []
    const test = start(serve(steps(calls), (app) => app.use(sagaDb(store)())))
    await test.ready()
    await test.events.flush()
    expect(calls).toEqual([])
    expect((await store.get('saga-1'))?.status).toBe('running')
  })

  it('resumes undoing after a crash', async () => {
    const store = memorySagaStore()
    await store.insert(
      undefined,
      record({ status: 'compensating', step: 0, error: 'charge: card declined' }),
    )
    const calls: string[] = []
    const test = start(serve(steps(calls), (app) => app.use(sagaDb(store)())))
    await test.ready()
    await until(async () => (await store.get('saga-1'))?.status === 'compensated')
    expect(calls).toEqual(['release copy-1'])
  })

  it('stores the saga in the database provider store and through the step transaction', async () => {
    const store = memorySagaStore()
    const txs: unknown[] = []
    const watched: SagaStore = {
      ...store,
      update: (tx, next, expected) => {
        txs.push(tx)
        return store.update(tx, next, expected)
      },
    }
    const calls: string[] = []
    const test = start(serve(steps(calls), (app) => app.use(sagaDb(watched)())))
    const id = await run(test)
    expect((await store.get(id))?.status).toBe('done')
    // each step's progress is written with the step's transaction handle
    expect(txs.filter((tx) => tx !== undefined).length).toBe(3)
  })
})

async function until(check: () => Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return
    await Bun.sleep(10)
  }
  throw new Error('timed out waiting for the saga')
}
