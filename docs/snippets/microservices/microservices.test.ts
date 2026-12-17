import { afterAll, beforeAll, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app as catalog } from './catalog'
import { app as loans } from './loans'
import workspace from './workspace'

const saved = { secret: process.env.SERVICE_SECRET, url: process.env.CATALOG_URL }
beforeAll(() => {
  process.env.SERVICE_SECRET = 'one-long-random-secret-shared-by-the-system'
  catalog.listen(0)
  process.env.CATALOG_URL = `http://localhost:${catalog.server?.port}`
})
afterAll(async () => {
  await catalog.stop()
  process.env.SERVICE_SECRET = saved.secret
  process.env.CATALOG_URL = saved.url
  if (saved.secret === undefined) delete process.env.SERVICE_SECRET
  if (saved.url === undefined) delete process.env.CATALOG_URL
})

// loans runs in the test as a member; its calls go to the real catalog over a socket
const borrow = (bookId: string) =>
  testApp(loans).request('/loans', {
    user: { id: 'm1', role: 'member' },
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bookId }),
  })

it('the workspace lists the services and their ports', () => {
  expect(workspace.services.loans).toEqual({ path: 'services/loans', port: 3002 })
})

it('the microservices guide behaves as written', async () => {
  const ok = await borrow('b1')
  expect(ok.status).toBe(201)
  expect(await ok.json()).toEqual({ memberId: 'm1', title: 'The Dispossessed', reservedFor: 'm1' })

  const missing = await borrow('nope')
  expect(missing.status).toBe(404)
  expect(await missing.json()).toMatchObject({ code: 'BOOK_NOT_FOUND' })

  const withdrawn = await borrow('b2')
  expect(withdrawn.status).toBe(502)
  expect(await withdrawn.json()).toMatchObject({ code: 'BAD_GATEWAY' })

  const direct = await fetch(`${process.env.CATALOG_URL}/internal/books/b1/reserve`, {
    method: 'POST',
  })
  expect(direct.status).toBe(401)
  expect(await direct.json()).toMatchObject({ code: 'SERVICE_TOKEN_REQUIRED' })
})

it('the messaging part of the guide behaves as written', async () => {
  const { Broker } = await import('temenos')
  const { memoryBroker } = await import('temenos/testing')
  const { loans: loansApp, notifications, notices } = await import('./messaging')
  // #region test
  const broker = memoryBroker()
  const loansTest = testApp(loansApp, { overrides: [[Broker, broker]] })
  const notificationsTest = testApp(notifications, { overrides: [[Broker, broker]] })
  await notificationsTest.ready() // subscribes notifications to loans.loan-opened.v1

  const opened = await loansTest.request('/loans', {
    user: { id: 'm1', role: 'member' },
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dueAt: '2027-01-15' }),
  })
  expect(opened.status).toBe(201)
  await loansTest.events.flush() // the outbox hands the message to the broker
  await broker.settle() // notifications handles it
  expect(broker.published('loans.loan-opened.v1')).toHaveLength(1)
  expect(notices).toEqual(['m1: due 2027-01-15'])
  // #endregion test
  await Promise.all([loansTest.stop(), notificationsTest.stop()])
})

it('the contracts and commands part of the guide behaves as written', async () => {
  const { Broker } = await import('temenos')
  const { memoryBroker } = await import('temenos/testing')
  const m = await import('./contracts')
  const broker = memoryBroker()
  const tests = [m.loans, m.billing, m.notifications, m.reports].map((app) =>
    testApp(app, { overrides: [[Broker, broker]] }),
  )
  try {
    await Promise.all(tests.map((t) => t.ready()))
    const [loansTest] = tests
    const late = await loansTest?.request('/loans/l-1/late', {
      user: { id: 'm1', role: 'member' },
      method: 'POST',
    })
    expect(late?.status).toBe(201)
    await loansTest?.request('/returns', { method: 'POST' })
    for (let i = 0; i < 3; i++) {
      for (const t of tests) await t.events.flush()
      await broker.settle()
    }
    expect(m.charged).toEqual(['m1: 50'])
    expect(m.returned.sort()).toEqual(['v1 m1', 'v2 m1 late=true'])
  } finally {
    await Promise.all(tests.map((t) => t.stop()))
  }
})

it('the sagas part of the guide behaves as written', async () => {
  const { Broker } = await import('temenos')
  const { memoryBroker } = await import('temenos/testing')
  const m = await import('./sagas')
  const broker = memoryBroker()
  const tests = [m.loansService, m.catalog].map((app) =>
    testApp(app, { overrides: [[Broker, broker]] }),
  )
  const [loansTest] = tests as [ReturnType<typeof testApp>]
  const borrow = async (memberId: string, bookId: string) => {
    const response = await loansTest.request('/borrow', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId, bookId }),
    })
    const { sagaId } = (await response.json()) as { sagaId: string }
    for (let i = 0; i < 20; i++) {
      for (const t of tests) await t.events.flush()
      await broker.settle()
      const state = (await (await loansTest.request(`/borrow/${sagaId}`)).json()) as {
        status: string
        error?: string | null
      }
      if (state.status !== 'running' && state.status !== 'waiting') return state
      await Bun.sleep(10)
    }
    throw new Error('the saga did not finish')
  }
  try {
    await Promise.all(tests.map((t) => t.ready()))
    expect(await borrow('m-1', 'b-1')).toEqual({ status: 'done', error: null })
    expect(m.loans).toEqual(['b-1-copy-1'])
    // no copy left: the reservation is refused and nothing is undone but the member check
    expect((await borrow('m-1', 'b-gone')).status).toBe('compensated')
    // a member with fines fails at once, before anything was reserved
    expect(await borrow('m-fined', 'b-2')).toEqual({
      status: 'compensated',
      error: 'check-member: the member has unpaid fines',
    })
    expect(m.released).toEqual([])
  } finally {
    await Promise.all(tests.map((t) => t.stop()))
  }
})

it('the read models part of the guide behaves as written', async () => {
  const { Broker } = await import('temenos')
  const { memoryBroker } = await import('temenos/testing')
  const m = await import('./read-models')
  const broker = memoryBroker()
  const [catalogTest, loansTest] = [m.catalog, m.loans].map((app) =>
    testApp(app, { overrides: [[Broker, broker]] }),
  ) as [ReturnType<typeof testApp>, ReturnType<typeof testApp>]
  try {
    await loansTest.ready()
    await catalogTest.request('/books/b-1/Dune', { method: 'POST' })
    await catalogTest.request('/books/b-2/Emma', { method: 'POST' })
    await catalogTest.request('/books/b-2', { method: 'DELETE' })
    for (let i = 0; i < 3; i++) {
      await catalogTest.events.flush()
      await broker.settle()
      await loansTest.events.flush()
    }
    expect(await (await loansTest.request('/titles/b-1')).json()).toEqual({ title: 'Dune' })
    expect(await (await loansTest.request('/titles/b-2')).json()).toEqual({ title: null })
  } finally {
    await catalogTest.stop()
    await loansTest.stop()
  }
})
