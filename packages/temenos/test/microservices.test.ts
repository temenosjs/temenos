// MICROSERVICES §18 M1 exit: a two-service fixture system (test/fixtures/library-system) over real
// ports. Typed call, typed error, timeout, open circuit, a call refused without a service token,
// the acting user seen by the callee.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createApp } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { service } from '../src/services'
import { forgetService } from '../src/services/registry'
import {
  API_KEY_OF_USER,
  signServiceToken,
  userOfClaims,
  verifyServiceToken,
} from '../src/services/token'
import { behaviour, catalogApp } from './fixtures/library-system/services/catalog/src/app'
import { loansApp } from './fixtures/library-system/services/loans/src/app'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const SECRET = 'a-shared-system-secret-of-32-chars-or-more'

let catalog: ReturnType<typeof catalogApp>
let loans: ReturnType<typeof loansApp>
let catalogUrl = ''
let loansUrl = ''
const saved = { SERVICE_SECRET: process.env.SERVICE_SECRET, CATALOG_URL: process.env.CATALOG_URL }

beforeAll(() => {
  process.env.SERVICE_SECRET = SECRET
  catalog = catalogApp().listen(0)
  catalogUrl = `http://localhost:${catalog.server?.port}`
  process.env.CATALOG_URL = catalogUrl
  loans = loansApp().listen(0)
  loansUrl = `http://localhost:${loans.server?.port}`
})

afterAll(async () => {
  await loans.stop()
  await catalog.stop()
  // the fixture's client must not reach the startup check of apps in later test files
  forgetService('catalog')
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

afterEach(() => {
  behaviour.delayMs = 0
  behaviour.failWith = 0
})

const call = async (path: string, init: RequestInit & { user?: string } = {}) => {
  const { user = 'm1', ...rest } = init
  const headers = new Headers(rest.headers)
  if (user) headers.set('x-user', user)
  const response = await fetch(`${loansUrl}${path}`, { ...rest, headers })
  return { status: response.status, body: (await response.json()) as Json }
}

const borrow = (bookId: string, user = 'm1') =>
  call('/loans', {
    method: 'POST',
    user,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bookId }),
  })

describe('typed calls between services', () => {
  it('calls the other service and its internal route, acting for the logged-in user', async () => {
    const { status, body } = await borrow('b1', 'm7')
    expect(status).toBe(201)
    expect(body).toEqual({ memberId: 'm7', title: 'The Dispossessed', reservedFor: 'm7' })
  })

  it("gets the callee's own error code, typed, and turns it into its own error", async () => {
    const probe = await call('/loans/probe/nope')
    expect(probe.body.status).toBe(404)
    expect(probe.body.error).toMatchObject({ code: 'NOT_FOUND', statusCode: 404 })
    const { status, body } = await borrow('nope')
    expect(status).toBe(404)
    expect(body.code).toBe('BOOK_NOT_FOUND')
  })

  it('answers 502 when the callee refused and the caller throws the error on', async () => {
    const { status, body } = await borrow('b2')
    expect(status).toBe(502)
    expect(body.code).toBe('BAD_GATEWAY')
    expect(body.message).toContain("'catalog'")
  })

  it('carries the acting user, the calling service and the request id', async () => {
    const { body } = await call('/loans/whoami', {
      user: 'm3',
      headers: { 'x-request-id': 'req-42-from-the-edge' },
    })
    expect(body).toEqual({ user: 'm3', caller: 'loans', requestId: 'req-42-from-the-edge' })
  })
})

describe('when the other service is slow or failing', () => {
  it('gives up after the timeout with 504 SERVICE_TIMEOUT, and 503 to the end client', async () => {
    behaviour.delayMs = 600
    const started = Date.now()
    const probe = await call('/loans/probe/b1')
    expect(Date.now() - started).toBeLessThan(550)
    expect(probe.body.status).toBe(504)
    expect(probe.body.error.code).toBe('SERVICE_TIMEOUT')
    const { status, body } = await borrow('b1')
    expect(status).toBe(503)
    expect(body.code).toBe('SERVICE_UNAVAILABLE')
  })

  it('opens the circuit after repeated failures and stops calling', async () => {
    // the timeouts above opened it: wait for the trial call, whose success closes it again
    await Bun.sleep(1100)
    expect((await call('/loans/probe/b1')).body.status).toBe(200)
    behaviour.failWith = 500
    expect((await call('/loans/probe/b1')).body.status).toBe(500)
    expect((await call('/loans/probe/b1')).body.status).toBe(500)
    const before = behaviour.calls
    const open = await call('/loans/probe/b1')
    expect(open.body.status).toBe(503)
    expect(open.body.error.code).toBe('CIRCUIT_OPEN')
    expect(behaviour.calls).toBe(before)
    // after resetAfter one trial goes through; a success closes the circuit
    behaviour.failWith = 0
    await Bun.sleep(1100)
    expect((await call('/loans/probe/b1')).body.status).toBe(200)
  })

  it('refuses calls over the bulkhead at once with 503 SERVICE_BUSY', async () => {
    const narrow = service<ReturnType<typeof catalogApp>>('catalog', { bulkhead: 1, retry: false })
    behaviour.delayMs = 150
    const [first, second] = await Promise.all([
      narrow.books({ id: 'b1' }).get(),
      narrow.books({ id: 'b1' }).get(),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(503)
    expect((second.error as Json)?.value.code).toBe('SERVICE_BUSY')
  })

  it('answers 503 SERVICE_UNAVAILABLE for a service nobody listens on', async () => {
    const gone = service<ReturnType<typeof catalogApp>>('catalog', {
      url: 'http://127.0.0.1:9',
      retry: false,
    })
    const { status, error } = await gone.books({ id: 'b1' }).get()
    expect(status).toBe(503)
    expect((error as Json)?.value.code).toBe('SERVICE_UNAVAILABLE')
  })
})

describe('internal routes and service tokens', () => {
  const reserve = (headers: Record<string, string> = {}) =>
    fetch(`${catalogUrl}/internal/books/b1/reserve`, { method: 'POST', headers }).then(
      async (r) => ({ status: r.status, body: (await r.json()) as Json }),
    )

  it('refuses a call without a service token', async () => {
    const { status, body } = await reserve()
    expect(status).toBe(401)
    expect(body.code).toBe('SERVICE_TOKEN_REQUIRED')
  })

  it('refuses a forged, foreign or expired token', async () => {
    const forged = signServiceToken(
      { from: 'loans', to: 'catalog', user: null },
      Buffer.from('x'.repeat(40)),
    )
    const foreign = signServiceToken(
      { from: 'loans', to: 'members', user: null },
      Buffer.from(SECRET),
    )
    const old = signServiceToken(
      { from: 'loans', to: 'catalog', user: null },
      Buffer.from(SECRET),
      Math.floor(Date.now() / 1000) - 600,
    )
    for (const token of [forged, foreign, old, 'not-a-token']) {
      const { status, body } = await reserve({ 'x-service-token': token })
      expect(status).toBe(401)
      expect(body.code).toBe('INVALID_SERVICE_TOKEN')
    }
  })

  it('accepts a valid token, and a token from the previous secret while it rotates', async () => {
    const valid = signServiceToken(
      { from: 'billing', to: 'catalog', user: { id: 'm9' } },
      Buffer.from(SECRET),
    )
    expect((await reserve({ 'x-service-token': valid })).body).toEqual({
      bookId: 'b1',
      reservedFor: 'm9',
      caller: 'billing',
    })
    const previous = 'the-previous-system-secret-32-chars-long'
    process.env.SERVICE_SECRET_PREVIOUS = previous
    try {
      const rotated = signServiceToken(
        { from: 'billing', to: 'catalog', user: null },
        Buffer.from(previous),
      )
      expect((await reserve({ 'x-service-token': rotated })).status).toBe(201)
    } finally {
      delete process.env.SERVICE_SECRET_PREVIOUS
    }
  })

  it("carries the user's API key (scopes) on its own, checked, and puts it back on the user", () => {
    const secret = Buffer.from(SECRET)
    const user = { id: 'm1' }
    const key = Object.freeze({ prefix: 'sk', id: 'k1', tenant: null, scopes: ['loans:read'] })
    Object.defineProperty(user, API_KEY_OF_USER, { value: key, enumerable: false })
    const token = signServiceToken({ from: 'gateway', to: 'catalog', user }, secret)
    const claims = verifyServiceToken(token, 'catalog', [secret])
    if (typeof claims === 'string') throw new Error(claims)
    expect(claims.usr).toEqual({ id: 'm1' })
    const back = userOfClaims(claims) as unknown as Record<symbol, unknown>
    expect(back[API_KEY_OF_USER]).toEqual(key)
    expect(Object.keys(back)).toEqual(['id'])
    // a user with no key: no claim, and nothing put back
    const plain = verifyServiceToken(
      signServiceToken({ from: 'gateway', to: 'catalog', user: { id: 'm2' } }, secret),
      'catalog',
      [secret],
    )
    if (typeof plain === 'string') throw new Error(plain)
    expect(plain.key).toBeUndefined()
    expect(
      (userOfClaims(plain) as unknown as Record<symbol, unknown>)[API_KEY_OF_USER],
    ).toBeUndefined()
  })

  it('keeps internal routes out of the API reference', async () => {
    const spec = (await fetch(`${catalogUrl}/docs/json`).then((r) => r.json())) as Json
    expect(Object.keys(spec.paths)).toContain('/books/{id}')
    expect(Object.keys(spec.paths).some((p) => p.startsWith('/internal'))).toBe(false)
  })

  it('does not allow a module to be both public and internal', async () => {
    const { routes } = await import('../src')
    expect(() => routes('/x', { public: true, internal: true })).toThrow(TemenosConfigError)
  })
})

describe('where a service is found', () => {
  it('refuses to start in production when a declared service has no address', async () => {
    service('nowhere-to-be-found')
    const app = createApp({ logger: { level: 'silent' } })
    process.env.NODE_ENV = 'production'
    try {
      expect(() => app.listen(0)).toThrow(/NOWHERE_TO_BE_FOUND_URL/)
    } finally {
      process.env.NODE_ENV = 'test'
      forgetService('nowhere-to-be-found')
      await app.stop().catch(() => {})
    }
  })
})
