import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import {
  Cache,
  type CacheProvider,
  createApp,
  definePlugin,
  memoryCache,
  type RateLimitRequest,
  routes,
  t,
} from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { TemenosConfigError } from '../src/errors/config-error'
import { registryOf } from '../src/plugins/registry'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' } } as const
const KEY = Symbol.for('temenos.apiKey')

/** x-user: the user; x-key: an API key `id:plan` the user logged in with; x-tenant: the tenant. */
function withAuth<A extends Parameters<typeof setAuthProvider>[0]>(app: A): A {
  setAuthProvider(app, {
    getSession: (request) => {
      const id = request.headers.get('x-user')
      if (!id) return null
      const user = { id } as Record<string | symbol, unknown>
      const key = request.headers.get('x-key')
      if (key) {
        const [keyId, plan] = key.split(':')
        Object.defineProperty(user, KEY, {
          value: { prefix: 'sk_live', id: keyId, tenant: null, scopes: [], data: { plan } },
        })
      }
      return { user: user as never }
    },
  })
  return app
}

const books = routes('/books', { public: true })
  .get('/', () => 'list')
  .get('/other', () => 'other')

type App = { handle: (r: Request) => Response | Promise<Response> }
const call = (
  app: App,
  path: string,
  headers: Record<string, string> = {},
  init: RequestInit = {},
) => app.handle(new Request(`http://localhost${path}`, { ...init, headers }))
const from = (address: string) => ({ 'x-forwarded-for': address })

const savedEnv = { node: process.env.NODE_ENV, proxy: process.env.TRUST_PROXY }
afterEach(() => {
  for (const [name, value] of [
    ['NODE_ENV', savedEnv.node],
    ['TRUST_PROXY', savedEnv.proxy],
  ] as const) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

describe("by: 'tenant'", () => {
  const build = () =>
    withAuth(
      createApp({
        ...quiet,
        tenant: (request) => request.headers.get('x-tenant'),
        security: { rateLimit: { max: 2, per: '1m', by: 'tenant' }, trustProxy: true },
      }).use(books),
    )

  it('counts the tenant, whoever and wherever its requests come from', async () => {
    const app = build()
    const as = (user: string, address: string) =>
      call(app, '/books/', { 'x-tenant': 'acme', 'x-user': user, ...from(address) })
    expect((await as('ann', '1.0.0.1')).status).toBe(200)
    expect((await as('bob', '1.0.0.2')).status).toBe(200)
    expect((await as('cid', '1.0.0.3')).status).toBe(429)
    expect((await call(app, '/books/', { 'x-tenant': 'globex', ...from('1.0.0.1') })).status).toBe(
      200,
    )
  })

  it('counts a request without a tenant by its address', async () => {
    const app = build()
    expect((await call(app, '/books/', from('2.0.0.1'))).status).toBe(200)
    expect((await call(app, '/books/', from('2.0.0.1'))).status).toBe(200)
    expect((await call(app, '/books/', from('2.0.0.1'))).status).toBe(429)
    expect((await call(app, '/books/', from('2.0.0.2'))).status).toBe(200)
  })
})

describe("by: 'apiKey'", () => {
  const plans: Record<string, number> = { free: 1, pro: 3 }
  const build = () =>
    withAuth(
      createApp({
        ...quiet,
        security: {
          rateLimit: {
            max: ({ apiKey }) => plans[(apiKey?.data as { plan?: string })?.plan ?? ''] ?? 2,
            per: '1m',
            by: 'apiKey',
          },
          trustProxy: true,
        },
      }).use(books),
    )

  it('counts each key on its own, with the budget of its plan', async () => {
    const app = build()
    const withKey = (key: string) => call(app, '/books/', { 'x-user': 'ann', 'x-key': key })
    expect((await withKey('k1:free')).status).toBe(200)
    expect((await withKey('k1:free')).status).toBe(429)
    const pro = [await withKey('k2:pro'), await withKey('k2:pro'), await withKey('k2:pro')]
    expect(pro.map((r) => r.status)).toEqual([200, 200, 200])
    expect(pro[0]?.headers.get('ratelimit-limit')).toBe('3')
    expect((await withKey('k2:pro')).status).toBe(429)
  })

  it('counts a request without a key by its address', async () => {
    const app = build()
    const anon = () => call(app, '/books/', from('3.0.0.1'))
    expect([(await anon()).status, (await anon()).status, (await anon()).status]).toEqual([
      200, 200, 429,
    ])
  })
})

describe('several limits at once', () => {
  const build = () =>
    withAuth(
      createApp({
        ...quiet,
        tenant: (request) => request.headers.get('x-tenant'),
        security: {
          rateLimit: [
            { max: 2, per: '1m' },
            { max: 3, per: '1m', by: 'tenant' },
          ],
          trustProxy: true,
        },
      }).use(books),
    )

  it('refuses a request over any of them; the limits after a refusal do not count it', async () => {
    const app = build()
    const go = (address: string) => call(app, '/books/', { 'x-tenant': 'acme', ...from(address) })
    expect((await go('4.0.0.1')).status).toBe(200)
    expect((await go('4.0.0.1')).status).toBe(200)
    // the address is spent, the tenant is not
    expect((await go('4.0.0.1')).status).toBe(429)
    // another address of the same tenant: the tenant's third
    expect((await go('4.0.0.2')).status).toBe(200)
    // the tenant is spent now, whatever the address
    expect((await go('4.0.0.3')).status).toBe(429)
  })

  it('reports the limit with the fewest requests left', async () => {
    const app = build()
    const first = await call(app, '/books/', { 'x-tenant': 'initech', ...from('5.0.0.1') })
    expect(first.headers.get('ratelimit-limit')).toBe('2')
    expect(first.headers.get('ratelimit-remaining')).toBe('1')
    await call(app, '/books/', { 'x-tenant': 'initech', ...from('5.0.0.2') })
    const third = await call(app, '/books/', { 'x-tenant': 'initech', ...from('5.0.0.3') })
    expect(third.headers.get('ratelimit-limit')).toBe('3')
    expect(third.headers.get('ratelimit-remaining')).toBe('0')
  })

  it('works on a route, and is shown in OpenAPI', async () => {
    const app = createApp({ ...quiet, security: { trustProxy: true } }).use(
      routes('/members', { public: true }).get('/', () => 'ok', {
        rateLimit: [
          { max: 5, per: '1m' },
          { max: ({ ip }) => (ip === '6.0.0.1' ? 1 : 5), per: '10m', by: ({ ip }) => ip },
        ],
      }),
    )
    expect((await call(app, '/members/', from('6.0.0.1'))).status).toBe(200)
    expect((await call(app, '/members/', from('6.0.0.1'))).status).toBe(429)
    expect((await call(app, '/members/', from('6.0.0.2'))).status).toBe(200)
    const spec = (await (await call(app, '/docs/json')).json()) as Json
    expect(spec.paths['/members'].get['x-rate-limit']).toEqual([
      { max: 5, per: '1m' },
      { per: '10m', by: 'custom' },
    ])
  })
})

describe('by: a function', () => {
  // a login: counted per address and per account, so guessing one account from many addresses fails
  const build = () =>
    createApp({ ...quiet, security: { trustProxy: true } }).use(
      routes('/session', { public: true }).post('/', ({ body }) => ({ email: body.email }), {
        body: t.Object({ email: t.String(), password: t.String() }),
        rateLimit: [
          { max: 10, per: '15m' },
          {
            max: 2,
            per: '15m',
            by: ({ body }: RateLimitRequest) => {
              const email = (body as { email?: unknown } | undefined)?.email
              return typeof email === 'string' ? email.toLowerCase() : null
            },
          },
        ],
      }),
    )
  const login = (app: App, email: unknown, address: string) =>
    call(
      app,
      '/session/',
      { 'content-type': 'application/json', ...from(address) },
      { method: 'POST', body: JSON.stringify({ email, password: 'x' }) },
    )

  it('reads the body before it is validated, and counts by what it returns', async () => {
    const app = build()
    expect((await login(app, 'ann@example.com', '7.0.0.1')).status).toBe(201)
    expect((await login(app, 'ANN@example.com', '7.0.0.2')).status).toBe(201)
    expect((await login(app, 'ann@example.com', '7.0.0.3')).status).toBe(429)
    expect((await login(app, 'bob@example.com', '7.0.0.3')).status).toBe(201)
  })

  it('leaves a request out of the limit when it returns null', async () => {
    const app = build()
    // no email: only the address limit counts, and validation answers 400
    for (let i = 0; i < 4; i++) expect((await login(app, 42, '7.1.0.1')).status).toBe(400)
  })

  it('fails the request when it returns something that is not a name', async () => {
    const app = createApp({ ...quiet }).use(
      routes('/x', { public: true }).get('/', () => 'x', {
        rateLimit: { max: 1, per: '1m', by: () => ({}) as never },
      }),
    )
    expect((await call(app, '/x/')).status).toBe(500)
  })

  it('may be async', async () => {
    const app = createApp({ ...quiet }).use(
      routes('/x', { public: true }).get('/', () => 'x', {
        rateLimit: { max: async () => 1, per: '1m', by: async () => 'everyone' },
      }),
    )
    expect((await call(app, '/x/')).status).toBe(200)
    expect((await call(app, '/x/')).status).toBe(429)
  })
})

describe('max: a function', () => {
  it('Infinity leaves the request out of the limit', async () => {
    const app = withAuth(
      createApp({
        ...quiet,
        security: {
          rateLimit: { max: ({ user }) => (user?.id === 'ops' ? Infinity : 1), per: '1m' },
        },
      }).use(books),
    )
    for (let i = 0; i < 3; i++)
      expect((await call(app, '/books/', { 'x-user': 'ops' })).status).toBe(200)
    expect((await call(app, '/books/', { 'x-user': 'ann' })).status).toBe(200)
    expect((await call(app, '/books/', { 'x-user': 'ann' })).status).toBe(429)
  })

  it('0 refuses every request', async () => {
    const app = createApp({ ...quiet, security: { rateLimit: { max: () => 0, per: '1m' } } }).use(
      books,
    )
    const res = await call(app, '/books/')
    expect(res.status).toBe(429)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('a value that is not a count fails the request', async () => {
    const app = createApp({ ...quiet, security: { rateLimit: { max: () => 1.5, per: '1m' } } }).use(
      books,
    )
    expect((await call(app, '/books/')).status).toBe(500)
  })
})

/** Waits until the clock is `at` ms into a window of `windowMs`. */
async function intoWindow(windowMs: number, at: number) {
  const into = Date.now() % windowMs
  await Bun.sleep(into <= at ? at - into : windowMs - into + at)
}

describe("algorithm: 'sliding'", () => {
  const build = (cache?: CacheProvider) => {
    const app = createApp({
      ...quiet,
      security: { rateLimit: { max: 4, per: '400ms', algorithm: 'sliding' } },
    })
    const shared =
      cache &&
      definePlugin({
        name: 'shared',
        provides: Cache,
        setup: ({ provide }) => provide(Cache, cache),
      })
    return (shared ? app.use(shared()) : app).use(books)
  }

  for (const [where, cache] of [
    ['in memory', undefined],
    ['in a shared cache', memoryCache()],
  ] as const) {
    it(`does not let a client send the budget twice across a window edge (${where})`, async () => {
      const app = build(cache)
      await intoWindow(400, 300)
      for (let i = 0; i < 4; i++) expect((await call(app, '/books/')).status).toBe(200)
      // just past the edge, the previous window still weighs almost in full
      await intoWindow(400, 20)
      const refused = await call(app, '/books/')
      expect(refused.status).toBe(429)
      const retry = Number(refused.headers.get('retry-after'))
      expect(retry).toBeGreaterThanOrEqual(1)
      // later in the window, enough of the previous one has slid out
      await intoWindow(400, 330)
      expect((await call(app, '/books/')).status).toBe(200)
    })
  }

  it('counts one client across two instances sharing a cache', async () => {
    const shared = memoryCache()
    const a = build(shared)
    const b = build(shared)
    await intoWindow(400, 10)
    const codes = []
    for (const app of [a, b, a, b, a]) codes.push((await call(app, '/books/')).status)
    expect(codes).toEqual([200, 200, 200, 200, 429])
  })

  it('falls back to fixed windows, and says so, when the cache cannot read a counter', async () => {
    const counts = new Map<string, number>()
    const app = build({
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      increment: async (key) => {
        counts.set(key, (counts.get(key) ?? 0) + 1)
        return counts.get(key) as number
      },
    })
    const warn = spyOn(registryOf(app)?.logger as { warn: (m: string) => void }, 'warn')
    await intoWindow(400, 10)
    for (let i = 0; i < 4; i++) expect((await call(app, '/books/')).status).toBe(200)
    expect((await call(app, '/books/')).status).toBe(429)
    const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('sliding'))
    expect(said).toHaveLength(1)
    expect([...counts.keys()].every((k) => k.startsWith('temenos:rl:'))).toBe(true)
  })
})

describe('checked when declared', () => {
  it('rejects an unknown by, algorithm or an empty list', () => {
    const bad = [
      { max: 1, per: '1m', by: 'org' },
      { max: 1, per: '1m', algorithm: 'bucket' },
      [],
      [
        { max: 1, per: '1m' },
        { max: -1, per: '1m' },
      ],
    ]
    for (const option of bad) {
      expect(() => routes('/x').get('/', () => 1, { rateLimit: option as never })).toThrow(
        TemenosConfigError,
      )
      expect(() => createApp({ security: { rateLimit: option as never } })).toThrow(
        TemenosConfigError,
      )
    }
  })
})

describe('TRUST_PROXY', () => {
  const build = () =>
    createApp({ ...quiet, security: { rateLimit: { max: 1, per: '1m' } } }).use(books)

  it('sets trustProxy when the app does not', async () => {
    process.env.TRUST_PROXY = '1'
    const app = build()
    expect((await call(app, '/books/', from('9.9.9.9, 8.0.0.1'))).status).toBe(200)
    expect((await call(app, '/books/', from('9.9.9.9, 8.0.0.2'))).status).toBe(200)
  })

  it('is off when false, and checked', () => {
    process.env.TRUST_PROXY = 'false'
    expect(() => build()).not.toThrow()
    process.env.TRUST_PROXY = 'yes'
    expect(() => build()).toThrow(/TRUST_PROXY/)
  })

  it('in production, warns once when a proxy is in front but not trusted', async () => {
    delete process.env.TRUST_PROXY
    const app = build()
    const warn = spyOn(registryOf(app)?.logger as { warn: (m: string) => void }, 'warn')
    process.env.NODE_ENV = 'production'
    await call(app, '/books/')
    await call(app, '/books/other', from('8.1.0.1'))
    await call(app, '/books/other', from('8.1.0.2'))
    const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('trustProxy'))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('TRUST_PROXY=1')
  })
})

describe('always: app limits that also count on routes with their own', () => {
  const build = () =>
    createApp({
      ...quiet,
      tenant: (request) => request.headers.get('x-tenant'),
      security: {
        trustProxy: true,
        rateLimit: [
          { max: 100, per: '1m' },
          { max: 3, per: '1m', by: 'tenant', always: true },
        ],
      },
    }).use(
      routes('/loans', { public: true })
        .get('/', () => 'list')
        .post('/', () => 'made', { rateLimit: { max: 50, per: '1m' } })
        .get('/probe', () => 'ok', { rateLimit: false }),
    )

  it('keeps the tenant quota on a route with a budget of its own', async () => {
    const app = build()
    const as = (method: string, address: string) =>
      call(app, '/loans/', { 'x-tenant': 'acme', ...from(address) }, { method })
    expect((await as('GET', '9.0.0.1')).status).toBe(200)
    expect((await as('POST', '9.0.0.2')).status).toBe(201)
    expect((await as('POST', '9.0.0.3')).status).toBe(201)
    // the tenant's fourth, whichever route
    expect((await as('POST', '9.0.0.4')).status).toBe(429)
    expect((await as('GET', '9.0.0.5')).status).toBe(429)
  })

  it('does not count a route with rateLimit: false', async () => {
    const app = build()
    for (let i = 0; i < 5; i++)
      expect((await call(app, '/loans/probe', { 'x-tenant': 'globex' })).status).toBe(200)
  })

  it('is refused on a route, where it means nothing', () => {
    expect(() =>
      routes('/x').get('/', () => 1, { rateLimit: { max: 1, per: '1m', always: true } }),
    ).toThrow(/always is for the app/)
  })
})

describe('paths with no route', () => {
  it('use the app budget, so probing for paths is limited', async () => {
    const app = createApp({
      ...quiet,
      security: { rateLimit: { max: 2, per: '1m' }, trustProxy: true },
    }).use(books)
    expect((await call(app, '/nope', from('9.1.0.1'))).status).toBe(404)
    expect((await call(app, '/books/', from('9.1.0.1'))).status).toBe(200)
    const refused = await call(app, '/wp-admin', from('9.1.0.1'))
    expect(refused.status).toBe(429)
    expect(((await refused.json()) as Json).code).toBe('RATE_LIMITED')
    expect((await call(app, '/nope', from('9.1.0.2'))).status).toBe(404)
  })

  it('are not counted when the app budget is off', async () => {
    const app = createApp({ ...quiet, security: { rateLimit: false } }).use(books)
    for (let i = 0; i < 5; i++) expect((await call(app, '/nope')).status).toBe(404)
  })
})

describe('concurrent: requests in flight', () => {
  const build = () => {
    const gates: (() => void)[] = []
    const app = withAuth(
      createApp({ ...quiet, security: { rateLimit: false } }).use(
        routes('/reports', { public: true }).get(
          '/',
          () => new Promise<string>((done) => gates.push(() => done('report'))),
          { rateLimit: [{ concurrent: 2, by: 'user' }] },
        ),
      ),
    )
    return {
      app,
      open: () => {
        for (const g of gates.splice(0)) g()
      },
    }
  }

  it('refuses a third request while two are running, and frees a place when one ends', async () => {
    const { app, open } = build()
    const first = call(app, '/reports/', { 'x-user': 'ann' })
    const second = call(app, '/reports/', { 'x-user': 'ann' })
    await Bun.sleep(5)
    const third = await call(app, '/reports/', { 'x-user': 'ann' })
    expect(third.status).toBe(429)
    expect(((await third.json()) as Json).code).toBe('CONCURRENCY_LIMITED')
    expect(third.headers.get('retry-after')).toBe('1')
    // another user is not held up
    const bob = call(app, '/reports/', { 'x-user': 'bob' })
    await Bun.sleep(5)
    open()
    expect((await first).status).toBe(200)
    expect((await second).status).toBe(200)
    expect((await bob).status).toBe(200)
    await Bun.sleep(5)
    const again = call(app, '/reports/', { 'x-user': 'ann' })
    await Bun.sleep(5)
    open()
    expect((await again).status).toBe(200)
  })

  it('frees the place when the handler fails', async () => {
    const app = createApp({ ...quiet, security: { rateLimit: false } }).use(
      routes('/x', { public: true }).get(
        '/',
        () => {
          throw new Error('boom')
        },
        { rateLimit: { concurrent: 1 } },
      ),
    )
    for (let i = 0; i < 3; i++) {
      expect((await call(app, '/x/')).status).toBe(500)
      await Bun.sleep(1)
    }
  })

  it('works as an app limit too', async () => {
    const gates: (() => void)[] = []
    const app = createApp({ ...quiet, security: { rateLimit: [{ concurrent: 1 }] } }).use(
      routes('/slow', { public: true }).get(
        '/',
        () => new Promise<string>((done) => gates.push(() => done('ok'))),
      ),
    )
    const first = call(app, '/slow/')
    await Bun.sleep(5)
    expect((await call(app, '/slow/')).status).toBe(429)
    for (const g of gates.splice(0)) g()
    expect((await first).status).toBe(200)
    await Bun.sleep(5)
    const again = call(app, '/slow/')
    await Bun.sleep(5)
    for (const g of gates.splice(0)) g()
    expect((await again).status).toBe(200)
  })

  it('is checked when declared', () => {
    for (const option of [{ concurrent: 0 }, { concurrent: 2, max: 1, per: '1m' }])
      expect(() => routes('/x').get('/', () => 1, { rateLimit: option as never })).toThrow(
        TemenosConfigError,
      )
  })
})

describe('cost', () => {
  const build = (cache?: CacheProvider) => {
    const app = createApp({ ...quiet, security: { rateLimit: false } })
    const shared =
      cache &&
      definePlugin({
        name: 'shared',
        provides: Cache,
        setup: ({ provide }) => provide(Cache, cache),
      })
    return (shared ? app.use(shared()) : app).use(
      routes('/exports', { public: true }).get('/', () => 'csv', {
        query: t.Object({ rows: t.Optional(t.String()) }),
        rateLimit: {
          max: 10,
          per: '1m',
          cost: ({ request }) => (new URL(request.url).searchParams.get('rows') === 'all' ? 6 : 1),
        },
      }),
    )
  }

  for (const [where, cache] of [
    ['in memory', undefined],
    ['in a shared cache', memoryCache()],
  ] as const) {
    it(`an expensive request uses several units (${where})`, async () => {
      const app = build(cache)
      const all = await call(app, '/exports/?rows=all')
      expect(all.headers.get('ratelimit-remaining')).toBe('4')
      expect((await call(app, '/exports/')).headers.get('ratelimit-remaining')).toBe('3')
      expect((await call(app, '/exports/?rows=all')).status).toBe(429)
    })
  }

  it('works with a cache that only increments by one', async () => {
    const counts = new Map<string, number>()
    const app = build({
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      increment: async (key) => {
        counts.set(key, (counts.get(key) ?? 0) + 1)
        return counts.get(key) as number
      },
    })
    expect((await call(app, '/exports/?rows=all')).headers.get('ratelimit-remaining')).toBe('4')
  })
})

describe('/metrics', () => {
  it('counts refusals by route and limit, and store failures', async () => {
    const app = createApp({
      ...quiet,
      ops: { metrics: true },
      security: { rateLimit: { max: 1, per: '1m', by: 'user' } },
    }).use(books)
    await call(app, '/books/')
    await call(app, '/books/')
    await call(app, '/books/other')
    const text = await (await call(app, '/metrics')).text()
    expect(text).toContain('temenos_rate_limited_total{route="/books/",limit="user"} 1')
    expect(text).toContain('temenos_rate_limited_total{route="/books/other",limit="user"} 1')
    expect(text).toContain('temenos_rate_limit_store_errors_total 0')
  })
})
