// MICROSERVICES §8 / M6: the gateway in front of a fixture system, run in one process with
// testSystem: routing with the prefix taken off, the user checked once and passed on, internal and
// operational routes closed, rate limits, a merged API reference, and failures of a service.
import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, currentUser, errors, routes, t } from 'temenos'
import { callerService, forwarder, service } from 'temenos/services'
import { testSystem } from 'temenos/testing'
import { gateway } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

const BookError = errors({ NOT_FOUND: [404, 'No such book'] })
const Book = t.Object({ id: t.String(), title: t.String() })

function catalogApp() {
  return createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
    .use(
      routes('/books', { errors: BookError, public: true })
        .get(
          '/:id',
          ({ params }) => {
            if (params.id !== 'b1') throw BookError.NOT_FOUND()
            return { id: 'b1', title: 'The Left Hand of Darkness' }
          },
          { response: Book },
        )
        .get('/whoami/me', ({ request }) => ({
          user: currentUser()?.id ?? null,
          caller: callerService(),
          authorization: request.headers.get('authorization'),
          query: new URL(request.url).search,
        })),
    )
    .use(
      routes('/internal/books', { internal: true }).post('/:id/reserve', ({ params, user }) => ({
        bookId: params.id,
        reservedFor: user?.id ?? null,
      })),
    )
}
type CatalogApp = ReturnType<typeof catalogApp>
const catalog = service<CatalogApp>('catalog', { timeout: '200ms', retry: false, breaker: false })

function loansApp() {
  return createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
    routes('/loans').post(
      '/',
      async ({ body, user }) => {
        const { data, error } = await catalog.internal.books({ id: body.bookId }).reserve.post()
        if (error) throw error
        return { memberId: user.id, reservedFor: data.reservedFor }
      },
      { body: t.Object({ bookId: t.String() }) },
    ),
  )
}

function gatewayApp(options: Partial<Parameters<typeof gateway>[0]> = {}) {
  return createApp({ service: { name: 'gateway' }, logger: { level: 'silent' } }).use(
    gateway({
      routes: {
        '/catalog': { service: 'catalog', timeout: '200ms', retry: false },
        '/loans/*': 'loans',
      },
      ...options,
    }),
  )
}

const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

async function system(options: Partial<Parameters<typeof gateway>[0]> = {}) {
  const s = testSystem({
    gateway: gatewayApp(options),
    catalog: catalogApp(),
    loans: loansApp(),
  })
  stops.push(() => s.stop())
  await s.ready()
  return s
}

const json = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as Json,
})

describe('routing', () => {
  it('sends each prefix to its service, without the prefix, with the query', async () => {
    const s = await system()
    expect(await json(await s.gateway.request('/catalog/books/b1'))).toEqual({
      status: 200,
      body: { id: 'b1', title: 'The Left Hand of Darkness' },
    })
    const missing = await json(await s.gateway.request('/catalog/books/nope'))
    expect(missing.status).toBe(404)
    expect(missing.body.code).toBe('NOT_FOUND')
    const who = await json(await s.gateway.request('/catalog/books/whoami/me?page=2'))
    expect(who.body.query).toBe('?page=2')
    expect((await s.gateway.request('/nowhere')).status).toBe(404)
  })

  it('passes a body on, and the user on to the next service', async () => {
    const s = await system()
    const res = await s.gateway.request('/loans/loans', {
      method: 'POST',
      user: 'm1',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookId: 'b1' }),
    })
    expect(await json(res)).toEqual({ status: 201, body: { memberId: 'm1', reservedFor: 'm1' } })
  })
})

describe('auth at the edge', () => {
  it('checks the user once and passes it on; the credentials themselves stay at the edge', async () => {
    const s = await system()
    const who = await json(
      await s.gateway.request('/catalog/books/whoami/me', {
        user: 'm3',
        headers: { authorization: 'Bearer secret-token' },
      }),
    )
    // the user came in the service token; the call counts as an outside one (no calling service)
    expect(who.body).toMatchObject({ user: 'm3', caller: null, authorization: null })
  })

  it("'pass' sends the credentials on unchanged", async () => {
    const s = await system({ auth: 'pass' })
    const who = await json(
      await s.gateway.request('/catalog/books/whoami/me', {
        headers: { authorization: 'Bearer secret-token' },
      }),
    )
    expect(who.body.authorization).toBe('Bearer secret-token')
  })

  it('never reaches internal or operational routes', async () => {
    const s = await system()
    for (const path of [
      '/catalog/internal/books/b1/reserve',
      '/catalog/health',
      '/catalog/ready',
      '/catalog/metrics',
      '/catalog/docs/json',
    ]) {
      const res = await s.gateway.request(path, {
        method: path.includes('reserve') ? 'POST' : 'GET',
      })
      expect([path, res.status]).toEqual([path, 404])
    }
    // and a forwarded call refused by the service itself, whatever the path
    const forward = forwarder('catalog')
    const refused = await forward(
      new Request('http://x/internal/books/b1/reserve', { method: 'POST' }),
      '/internal/books/b1/reserve',
    )
    expect(refused.status).toBe(401)
    expect(((await refused.json()) as Json).code).toBe('SERVICE_TOKEN_REQUIRED')
  })
})

describe('limits and failures', () => {
  it('limits calls through the gateway', async () => {
    const s = await system({ rateLimit: { max: 2, per: '1m' } })
    const statuses = []
    for (let i = 0; i < 3; i++) statuses.push((await s.gateway.request('/catalog/books/b1')).status)
    expect(statuses).toEqual([200, 200, 429])
  })

  it('answers 503 when a service is down and 503 when it is too slow', async () => {
    const s = await system()
    s.faults.down('catalog')
    const down = await json(await s.gateway.request('/catalog/books/b1'))
    expect(down.status).toBe(503)
    expect(down.body.code).toBe('SERVICE_UNAVAILABLE')
    s.faults.slow('catalog', '1s')
    const slow = await json(await s.gateway.request('/catalog/books/b1'))
    expect(slow.status).toBe(504)
    expect(slow.body.code).toBe('SERVICE_TIMEOUT')
  })
})

describe('the API reference', () => {
  it("shows every service's routes under its prefix, without internal routes", async () => {
    const s = await system()
    const doc = (await (await s.gateway.request('/docs/json')).json()) as Json
    const paths = Object.keys(doc.paths)
    expect(paths).toContain('/catalog/books/{id}')
    expect(paths).toContain('/loans/loans')
    expect(paths.some((p) => p.includes('internal'))).toBe(false)
    expect(paths.some((p) => p.includes('*'))).toBe(false)
    const op = doc.paths['/catalog/books/{id}'].get
    expect(op.tags[0]).toStartWith('catalog')
  })

  it('still loads when a service cannot be read, and says which', async () => {
    const s = await system()
    s.faults.down('loans')
    const doc = (await (await s.gateway.request('/docs/json')).json()) as Json
    expect(Object.keys(doc.paths)).toContain('/catalog/books/{id}')
    expect(JSON.stringify(doc.tags)).toContain('loans')
  })
})

describe('options', () => {
  it('refuses routes that are not paths, and a missing service', () => {
    expect(() => gateway({ routes: {} })).toThrow(/at least one route/)
    expect(() => gateway({ routes: { catalog: 'catalog' } })).toThrow(/must be a path/)
    expect(() => gateway({ routes: { '/a': 'x', '/a/*': 'y' } })).toThrow(/given twice/)
    expect(() => gateway({ routes: { '/a': 'catalog' }, auth: 'trust' as never })).toThrow(
      /'verify' or 'pass'/,
    )
  })
})
