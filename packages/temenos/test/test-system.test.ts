// MICROSERVICES §11 / M6: testSystem (several services in one process), fakeService (typed fakes of
// another service), runSaga (sagas with step faults) and the fault helpers.
import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, currentUser, defineSaga, emit, errors, event, on, routes, t } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { callerService, service } from '../src/services'
import { forgetService } from '../src/services/registry'
import { fakeService, runSaga, testApp, testSystem } from '../src/testing'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

const LoanOpened = event(
  'system-test.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String(), bookId: t.String() }),
  { version: 1 },
)
const LoanChanged = event(
  'system-test.loan-changed',
  t.Object({ loanId: t.String(), status: t.String() }),
  { version: 1, ordered: true },
)

const BookError = errors({ NOT_FOUND: [404, 'No such book'] })
const titles: Record<string, string> = { b1: 'The Dispossessed', b2: 'Kindred' }
const reserved = new Map<string, string | null>()

function catalogApp() {
  return createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
    .use(
      routes('/books', { errors: BookError, public: true }).get(
        '/:id',
        ({ params }) => {
          const title = titles[params.id]
          if (!title) throw BookError.NOT_FOUND()
          return { id: params.id, title }
        },
        { response: t.Object({ id: t.String(), title: t.String() }) },
      ),
    )
    .use(
      routes('/internal/books', { internal: true })
        .post('/:id/reserve', ({ params }) => {
          reserved.set(params.id, currentUser()?.id ?? null)
          return { bookId: params.id, reservedFor: currentUser()?.id ?? null, by: callerService() }
        })
        .post('/:id/release', ({ params }) => {
          reserved.delete(params.id)
          return { bookId: params.id }
        }),
    )
}
type CatalogApp = ReturnType<typeof catalogApp>

const catalog = service<CatalogApp>('catalog', { timeout: '150ms', breaker: false })
const loansKept: string[] = []

const BorrowSaga = defineSaga('system-test.borrow', {
  input: t.Object({ memberId: t.String(), bookId: t.String() }),
})
  .step('reserve-copy', {
    run: async ({ bookId }) => {
      const { data, error } = await catalog.internal.books({ id: bookId }).reserve.post()
      if (error) throw error
      return data
    },
    undo: async ({ bookId }) => {
      await catalog.internal.books({ id: bookId }).release.post()
    },
  })
  .step('record-loan', {
    run: async ({ bookId }) => {
      loansKept.push(bookId)
      return { loanId: `loan-${bookId}` }
    },
    undo: async ({ bookId }) => {
      loansKept.splice(loansKept.indexOf(bookId), 1)
    },
  })

const LoanError = errors({ BOOK_NOT_FOUND: [404, 'No such book in the catalog'] })

function loansApp() {
  return createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
    .use(BorrowSaga)
    .use(
      routes('/loans', { errors: LoanError })
        .post(
          '/',
          async ({ body, user }) => {
            const { data: book, error } = await catalog.books({ id: body.bookId }).get()
            if (error?.status === 404) throw LoanError.BOOK_NOT_FOUND()
            if (error) throw error
            const { data: hold, error: refused } = await catalog.internal
              .books({ id: book.id })
              .reserve.post()
            if (refused) throw refused
            const loanId = `loan-${book.id}-${user.id}`
            emit(LoanOpened, { loanId, memberId: user.id, bookId: book.id })
            return { loanId, title: book.title, reservedFor: hold.reservedFor, by: hold.by }
          },
          { body: t.Object({ bookId: t.String() }) },
        )
        .post(
          '/:id/status',
          ({ params, body }) => {
            emit(LoanChanged, { loanId: params.id, status: body.status })
            return { ok: true }
          },
          { body: t.Object({ status: t.String() }) },
        ),
    )
}

const notices: string[] = []
const changes: string[] = []

function notificationsApp() {
  return createApp({ service: { name: 'notifications' }, logger: { level: 'silent' } })
    .use(
      on(LoanOpened, async function noticeOfLoan({ loanId, memberId }) {
        notices.push(`${memberId}:${loanId}`)
      }),
    )
    .use(
      on(LoanChanged, async function trackLoan({ loanId, status }) {
        changes.push(`${loanId}:${status}`)
      }),
    )
}

const stops: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  notices.length = 0
  changes.length = 0
  loansKept.length = 0
  reserved.clear()
})
// later test files must not see this file's client in the startup check
afterEach(() => forgetService('catalog'))

async function system() {
  const s = testSystem({
    catalog: catalogApp(),
    loans: loansApp(),
    notifications: notificationsApp(),
  })
  stops.push(() => s.stop())
  await s.ready()
  return s
}

describe('testSystem', () => {
  it('runs the services in one process: typed calls, signed tokens and events through the broker', async () => {
    const s = await system()
    const res = await s.loans.as('m1').loans.post({ bookId: 'b1' })
    expect(res.status).toBe(201)
    expect(res.data).toEqual({
      loanId: 'loan-b1-m1',
      title: 'The Dispossessed',
      reservedFor: 'm1',
      by: 'loans',
    })
    await s.settle()
    expect(notices).toEqual(['m1:loan-b1-m1'])
    expect(s.broker.published('system-test.loan-opened.v1')).toHaveLength(1)
    // the callee's own error comes back typed
    const missing = await s.loans.as('m1').loans.post({ bookId: 'nope' })
    expect(missing.status).toBe(404)
    expect((missing.error as Json)?.value.code).toBe('BOOK_NOT_FOUND')
  })

  it('checks the names: each app is the service it is given as', () => {
    expect(() => testSystem({ catalog: loansApp() })).toThrow(TemenosConfigError)
    expect(() =>
      testSystem({ catalog: createApp({ logger: { level: 'silent' } }) as never }),
    ).toThrow(/has no service name/)
  })

  it('a service down: callers get 503 SERVICE_UNAVAILABLE until it heals', async () => {
    const s = await system()
    s.faults.down('catalog')
    const res = await s.loans.as('m1').loans.post({ bookId: 'b1' })
    expect(res.status).toBe(503)
    expect((res.error as Json)?.value.code).toBe('SERVICE_UNAVAILABLE')
    s.faults.heal('catalog')
    expect((await s.loans.as('m1').loans.post({ bookId: 'b1' })).status).toBe(201)
  })

  it("a service slower than the caller's timeout: 503 to the end client", async () => {
    const s = await system()
    s.faults.slow('catalog', '400ms')
    const started = Date.now()
    const res = await s.loans.as('m1').loans.post({ bookId: 'b1' })
    expect(res.status).toBe(503)
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('a service failing with a status: the caller passes on 502 for a refusal', async () => {
    const s = await system()
    s.faults.failing('catalog', 500)
    const res = await s.loans.as('m1').loans.post({ bookId: 'b1' })
    expect(res.status).toBe(503)
    s.faults.failing('catalog', 409)
    const refused = await s.loans.as('m1').loans.post({ bookId: 'b1' })
    expect(refused.status).toBe(502)
  })

  it('the broker down: publishes fail until it heals (an app with an outbox keeps them, see drizzle)', async () => {
    const s = await system()
    s.faults.brokerDown()
    expect((await s.loans.as('m2').loans.post({ bookId: 'b2' })).status).toBe(201)
    await s.settle()
    expect(s.broker.published()).toHaveLength(0)
    s.faults.heal()
    await s.loans.as('m3').loans.post({ bookId: 'b2' })
    await s.settle()
    expect(notices).toEqual(['m3:loan-b2-m3'])
  })

  it('duplicate delivery: each listener still runs once', async () => {
    const s = await system()
    await s.loans.as('m1').loans.post({ bookId: 'b1' })
    await s.settle()
    await s.faults.duplicate()
    await s.faults.duplicate((m) => m.topic === 'system-test.loan-opened.v1')
    expect(notices).toEqual(['m1:loan-b1-m1'])
  })

  it('out-of-order delivery: the messages arrive in reverse', async () => {
    const s = await system()
    await s.faults.outOfOrder(async () => {
      for (const status of ['opened', 'renewed', 'returned']) {
        await s.loans.as('m1').loans({ id: 'l-1' }).status.post({ status })
        await s.loans.events.flush()
      }
    })
    expect(changes).toEqual(['l-1:returned', 'l-1:renewed', 'l-1:opened'])
  })
})

describe('fakeService', () => {
  it('answers a service call with typed data, and records the calls', async () => {
    const fake = fakeService<CatalogApp>('catalog')
    stops.push(() => fake.restore())
    fake.books({ id: 'b9' }).get.returns({ id: 'b9', title: 'Parable of the Sower' })
    fake.internal.books().reserve.post.returns((call) => ({
      bookId: call.path.split('/')[3] ?? '',
      reservedFor: 'm5',
      by: 'fake',
    }))
    const t1 = testApp(loansApp())
    stops.push(() => t1.stop())
    const res = await t1.as('m5').loans.post({ bookId: 'b9' })
    expect(res.status).toBe(201)
    expect(res.data).toMatchObject({ title: 'Parable of the Sower', reservedFor: 'm5', by: 'fake' })
    expect(fake.books({ id: 'b9' }).get.calls).toHaveLength(1)
    expect(fake.internal.books().reserve.post.calls[0]?.path).toBe('/internal/books/b9/reserve')
    expect(fake.calls).toHaveLength(2)
  })

  it('fails as the test says, and answers 501 FAKE_NOT_SET where nothing was set', async () => {
    const fake = fakeService<CatalogApp>('catalog')
    stops.push(() => fake.restore())
    fake.books().get.fails(404, { code: 'NOT_FOUND' })
    const t1 = testApp(loansApp())
    stops.push(() => t1.stop())
    const missing = await t1.as('m1').loans.post({ bookId: 'b1' })
    expect((missing.error as Json)?.value.code).toBe('BOOK_NOT_FOUND')
    fake.reset()
    const unset = await catalog.books({ id: 'b1' }).get()
    expect(unset.status).toBe(501)
    expect((unset.error as Json)?.value.code).toBe('FAKE_NOT_SET')
  })

  it('refuses a second fake or system of the same service', () => {
    const fake = fakeService<CatalogApp>('catalog')
    stops.push(() => fake.restore())
    expect(() => fakeService<CatalogApp>('catalog')).toThrow(TemenosConfigError)
    expect(() => testSystem({ catalog: catalogApp() })).toThrow(/already runs/)
  })
})

describe('runSaga', () => {
  it('runs a saga to the end and returns its record', async () => {
    const s = await system()
    const run = await runSaga(s.loans, BorrowSaga, { memberId: 'm1', bookId: 'b1' }, { user: 'm1' })
    expect(run.status).toBe('done')
    expect(run.results['record-loan']).toEqual({ loanId: 'loan-b1' })
    expect(reserved.get('b1')).toBe('m1')
  })

  it("'fail' undoes the steps before it", async () => {
    const s = await system()
    const run = await runSaga(
      s.loans,
      BorrowSaga,
      { memberId: 'm1', bookId: 'b1' },
      { faults: { 'record-loan': 'fail' } },
    )
    expect(run.status).toBe('compensated')
    expect(run.log.map((l) => `${l.step} ${l.outcome}`)).toContain('reserve-copy undone')
    expect(reserved.has('b1')).toBe(false)
    expect(loansKept).toEqual([])
  })

  it("'error-once' is retried; 'undo-error' stops the saga for a person", async () => {
    const s = await system()
    const retried = await runSaga(
      s.loans,
      BorrowSaga,
      { memberId: 'm1', bookId: 'b1' },
      { faults: { 'reserve-copy': 'error-once' } },
    )
    expect(retried.status).toBe('done')
    expect(retried.log.some((l) => l.outcome === 'retry')).toBe(true)
    const stuck = await runSaga(
      s.loans,
      BorrowSaga,
      { memberId: 'm1', bookId: 'b2' },
      { faults: { 'record-loan': 'fail', 'reserve-copy': 'undo-error' } },
    )
    expect(stuck.status).toBe('failed')
  })

  it('names a step that does not exist', async () => {
    const s = await system()
    await expect(
      runSaga(s.loans, BorrowSaga, { memberId: 'm', bookId: 'b1' }, { faults: { nope: 'fail' } }),
    ).rejects.toThrow(/no step is named 'nope'/)
  })
})
