import { describe, expect, it } from 'bun:test'
import { createApp, routes } from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { addressBucket } from '../src/elysia/rate-limit'
import { TemenosConfigError } from '../src/errors/config-error'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' } } as const

const loans = routes('/loans', { public: true })
  .get('/', () => 'list')
  .get('/other', () => 'other')
  .post('/', () => 'created', { rateLimit: { max: 2, per: '1m' } })
  .get('/free', () => 'free', { rateLimit: false })
  .get('/mine', () => 'mine', { rateLimit: { max: 2, per: '1m', by: 'user' } })

function build(security: object = {}) {
  const app = createApp({
    ...quiet,
    security: { rateLimit: { max: 3, per: '1m' }, ...security },
  }).use(loans)
  setAuthProvider(app, {
    getSession: (request) => {
      const id = request.headers.get('x-user')
      return id ? { user: { id } as never } : null
    },
  })
  return app
}

const get = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
) => app.handle(new Request(`http://localhost${path}`, { method, headers }))

const ip = (address: string) => ({ 'x-forwarded-for': address })

describe('the global default', () => {
  it('answers 429 RATE_LIMITED with Retry-After once the budget is spent', async () => {
    const app = build({ trustProxy: true })
    for (let i = 0; i < 3; i++) expect((await get(app, '/loans/', ip('1.1.1.1'))).status).toBe(200)
    const res = await get(app, '/loans/', ip('1.1.1.1'))
    expect(res.status).toBe(429)
    const body = (await res.json()) as Json
    expect(body.code).toBe('RATE_LIMITED')
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(Number(res.headers.get('retry-after'))).toBeLessThanOrEqual(60)
  })

  it('counts a client across every route, not per route', async () => {
    const app = build({ trustProxy: true })
    await get(app, '/loans/', ip('2.2.2.2'))
    await get(app, '/loans/other', ip('2.2.2.2'))
    await get(app, '/loans/', ip('2.2.2.2'))
    expect((await get(app, '/loans/other', ip('2.2.2.2'))).status).toBe(429)
  })

  it('keeps clients apart', async () => {
    const app = build({ trustProxy: true })
    for (let i = 0; i < 4; i++) await get(app, '/loans/', ip('3.3.3.3'))
    expect((await get(app, '/loans/', ip('3.3.3.3'))).status).toBe(429)
    expect((await get(app, '/loans/', ip('4.4.4.4'))).status).toBe(200)
  })

  it('reports the budget on every response', async () => {
    const app = build({ trustProxy: true })
    const first = await get(app, '/loans/', ip('5.5.5.5'))
    expect(first.headers.get('ratelimit-limit')).toBe('3')
    expect(first.headers.get('ratelimit-remaining')).toBe('2')
    expect(Number(first.headers.get('ratelimit-reset'))).toBeGreaterThan(0)
    const second = await get(app, '/loans/', ip('5.5.5.5'))
    expect(second.headers.get('ratelimit-remaining')).toBe('1')
  })

  it('can be turned off for the app', async () => {
    const app = build({ rateLimit: false, trustProxy: true })
    for (let i = 0; i < 10; i++) expect((await get(app, '/loans/', ip('6.6.6.6'))).status).toBe(200)
  })

  it('is 300 per minute when nothing is configured', async () => {
    const app = createApp(quiet).use(loans)
    const res = await get(app, '/loans/')
    expect(res.headers.get('ratelimit-limit')).toBe('300')
  })

  it('also limits unauthenticated 401s: guessing is what it is for', async () => {
    const guarded = routes('/secret').get('/', () => 'x')
    const app = createApp({
      ...quiet,
      security: { rateLimit: { max: 2, per: '1m' }, trustProxy: true },
    }).use(guarded)
    const codes = []
    for (let i = 0; i < 3; i++) codes.push((await get(app, '/secret/', ip('7.7.7.7'))).status)
    expect(codes).toEqual([401, 401, 429])
  })
})

describe('the route option', () => {
  it('replaces the global budget for that route, per route', async () => {
    const app = build({ trustProxy: true })
    const post = () => get(app, '/loans/', ip('8.8.8.8'), 'POST')
    expect((await post()).status).toBe(201)
    expect((await post()).status).toBe(201)
    expect((await post()).status).toBe(429)
    // the route's own budget did not eat the global one
    expect((await get(app, '/loans/other', ip('8.8.8.8'))).status).toBe(200)
  })

  it('rateLimit: false exempts a route', async () => {
    const app = build({ trustProxy: true })
    for (let i = 0; i < 6; i++)
      expect((await get(app, '/loans/free', ip('9.9.9.9'))).status).toBe(200)
  })

  it("by: 'user' counts the person, whatever address they come from", async () => {
    const app = build({ trustProxy: true })
    const as = (id: string, address: string) =>
      get(app, '/loans/mine', { 'x-user': id, ...ip(address) })
    expect((await as('ann', '10.0.0.1')).status).toBe(200)
    expect((await as('ann', '10.0.0.2')).status).toBe(200)
    expect((await as('ann', '10.0.0.3')).status).toBe(429)
    expect((await as('bob', '10.0.0.1')).status).toBe(200)
  })

  it("by: 'user' falls back to the address for a visitor", async () => {
    const app = build({ trustProxy: true })
    const anon = () => get(app, '/loans/mine', ip('10.1.1.1'))
    await anon()
    await anon()
    expect((await anon()).status).toBe(429)
  })

  it('is written into the OpenAPI operation', async () => {
    const app = build({ trustProxy: true })
    const spec = (await (await get(app, '/docs/json', ip('11.1.1.1'))).json()) as Json
    expect(spec.paths['/loans'].post['x-rate-limit']).toEqual({ max: 2, per: '1m' })
  })

  it('rejects a nonsense limit when the route is declared', () => {
    expect(() => routes('/x').get('/', () => 1, { rateLimit: { max: 0, per: '1m' } })).toThrow(
      TemenosConfigError,
    )
    expect(() =>
      routes('/x').get('/', () => 1, { rateLimit: { max: 5, per: 'soon' as never } }),
    ).toThrow(TemenosConfigError)
  })
})

describe('the window', () => {
  it('opens again after `per`', async () => {
    const app = createApp({
      ...quiet,
      security: { rateLimit: { max: 1, per: '100ms' }, trustProxy: true },
    }).use(loans)
    expect((await get(app, '/loans/', ip('12.1.1.1'))).status).toBe(200)
    expect((await get(app, '/loans/', ip('12.1.1.1'))).status).toBe(429)
    await Bun.sleep(130)
    expect((await get(app, '/loans/', ip('12.1.1.1'))).status).toBe(200)
  })
})

describe('trustProxy', () => {
  const app = (trustProxy?: boolean | number) =>
    createApp({
      ...quiet,
      security: {
        rateLimit: { max: 1, per: '1m' },
        ...(trustProxy !== undefined && { trustProxy }),
      },
    }).use(loans)

  it('ignores X-Forwarded-For by default, so it cannot be used to dodge the limit', async () => {
    const a = app()
    expect((await get(a, '/loans/', ip('1.2.3.4'))).status).toBe(200)
    expect((await get(a, '/loans/', ip('5.6.7.8'))).status).toBe(429)
  })

  it('true trusts one proxy: the last entry, which the proxy itself wrote', async () => {
    const a = app(true)
    // the client forged the left part; only the right-most entry is the proxy's observation
    expect((await get(a, '/loans/', ip('9.9.9.9, 1.2.3.4'))).status).toBe(200)
    expect((await get(a, '/loans/', ip('8.8.8.8, 1.2.3.4'))).status).toBe(429)
    expect((await get(a, '/loans/', ip('8.8.8.8, 5.6.7.8'))).status).toBe(200)
  })

  it('a number trusts that many proxies', async () => {
    const a = app(2)
    expect((await get(a, '/loans/', ip('9.9.9.9, 1.2.3.4, 10.0.0.1'))).status).toBe(200)
    expect((await get(a, '/loans/', ip('7.7.7.7, 1.2.3.4, 10.0.0.2'))).status).toBe(429)
  })

  it('falls back to the connection when the header has fewer entries than proxies', async () => {
    const a = app(3)
    expect((await get(a, '/loans/', ip('1.2.3.4'))).status).toBe(200)
    // no usable address in tests (no socket), so both share one bucket
    expect((await get(a, '/loans/', ip('5.6.7.8'))).status).toBe(429)
  })

  it('is validated when the app is created', () => {
    expect(() => createApp({ security: { trustProxy: -1 } })).toThrow(TemenosConfigError)
    expect(() => createApp({ security: { trustProxy: 1.5 } })).toThrow(TemenosConfigError)
  })

  it('is validated for the global limit too', () => {
    expect(() => createApp({ security: { rateLimit: { max: 0, per: '1m' } } })).toThrow(/max/)
    expect(() => createApp({ security: { rateLimit: { max: 1, per: 'soon' as never } } })).toThrow(
      TemenosConfigError,
    )
  })
})

describe('apps are separate', () => {
  it('does not share counters between two apps', async () => {
    const a = createApp({ ...quiet, security: { rateLimit: { max: 1, per: '1m' } } }).use(loans)
    const b = createApp({ ...quiet, security: { rateLimit: { max: 1, per: '1m' } } }).use(loans)
    expect((await get(a, '/loans/')).status).toBe(200)
    expect((await get(a, '/loans/')).status).toBe(429)
    expect((await get(b, '/loans/')).status).toBe(200)
  })
})

describe('IPv6 addresses', () => {
  it('are counted by their /64: one connection cannot rotate through its own addresses', async () => {
    const app = build({ trustProxy: true })
    const get = (address: string) =>
      app.handle(new Request('http://localhost/loans', { headers: ip(address) }))
    for (const end of ['1', '2', 'aaaa:bbbb:cccc:dddd']) {
      expect((await get(`2001:db8:12:34::${end}`)).status).toBe(200)
    }
    expect((await get('2001:db8:12:34:9:9:9:9')).status).toBe(429)
    // the next /64 is someone else
    expect((await get('2001:db8:12:35::1')).status).toBe(200)
  })

  it('name a bucket: IPv4 as it is, IPv4 written as IPv6 too, anything else untouched', () => {
    expect(addressBucket('203.0.113.7')).toBe('203.0.113.7')
    expect(addressBucket('2001:DB8:0012:34:a:b:c:d')).toBe('2001:db8:12:34::/64')
    expect(addressBucket('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(addressBucket('::1')).toBe('0:0:0:0::/64')
    expect(addressBucket('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
    expect(addressBucket('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(addressBucket('::ffff:cb00:7107')).toBe('203.0.113.7')
    expect(addressBucket('unknown')).toBe('unknown')
    expect(addressBucket('1:2:3')).toBe('1:2:3')
    expect(addressBucket('a::b::c')).toBe('a::b::c')
  })
})
