import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import {
  Cache,
  type CacheProvider,
  cache,
  createApp,
  definePlugin,
  memoryCache,
  routes,
  t,
  verifyWebhook,
} from '../src'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const quiet = { logger: { level: 'silent' as const } }

/** Runs `fn` inside a request of `app` (services need an app) and reports its result or error. */
async function inApp(app: { handle: (r: Request) => Response | Promise<Response> }) {
  return async (path: string): Promise<{ status: number; body: Json }> => {
    const r = await app.handle(new Request(`http://localhost${path}`))
    return { status: r.status, body: await r.json() }
  }
}
const probe = (fn: () => Promise<unknown>) => async () => {
  try {
    return { ok: (await fn()) ?? null }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

const withCache = (provider: CacheProvider) =>
  definePlugin({
    name: 'test-cache',
    provides: Cache,
    setup: ({ provide }) => provide(Cache, provider),
  })

describe('memoryCache()', () => {
  it('stores, expires and deletes', async () => {
    const m = memoryCache()
    await m.set('a', { n: 1 })
    expect(await m.get('a')).toEqual({ n: 1 })
    await m.set('b', 'x', { ttl: 0.01 })
    await Bun.sleep(30)
    expect(await m.get('b')).toBeUndefined()
    await m.delete('a')
    expect(await m.get('a')).toBeUndefined()
  })

  it('is bounded: the expired go first, then the oldest', async () => {
    const m = memoryCache({ maxEntries: 3 })
    await m.set('old', 1)
    await m.set('short', 2, { ttl: 0.01 })
    await m.set('c', 3)
    await Bun.sleep(30)
    await m.set('d', 4) // makes room by dropping the expired entry
    expect(await m.get('old')).toBe(1)
    await m.set('e', 5) // full of live entries: the oldest goes
    expect(await m.get('old')).toBeUndefined()
    expect(await m.get('e')).toBe(5)
  })

  it('increments atomically and sets the ttl on the first hit only', async () => {
    const m = memoryCache()
    const counts = await Promise.all([1, 2, 3, 4].map(() => m.increment?.('n', { ttl: 60 })))
    expect(counts).toEqual([1, 2, 3, 4])
    const short = memoryCache()
    await short.increment?.('n', { ttl: 0.2 })
    await Bun.sleep(40)
    await short.increment?.('n', { ttl: 60 }) // does not extend the first window
    await Bun.sleep(250)
    expect(await short.increment?.('n', { ttl: 60 })).toBe(1)
  })

  it('reads a counter without changing it', async () => {
    const m = memoryCache()
    expect(await m.count?.('n')).toBe(0)
    await m.increment?.('n', { ttl: 60 })
    await m.increment?.('n', { ttl: 60 })
    expect(await m.count?.('n')).toBe(2)
    expect(await m.count?.('n')).toBe(2)
    await m.set('json', 'text')
    expect(await m.count?.('json')).toBe(0)
  })
})

describe('the cache service with no plugin', () => {
  it('works from memory: set, get, delete, wrap, increment', async () => {
    const app = createApp(quiet).use(
      routes('/c', { public: true }).get(
        '/',
        probe(async () => {
          await cache.set('k', { n: 1 }, { ttl: 60 })
          const got = await cache.get('k')
          await cache.delete('k')
          let computed = 0
          const compute = async () => ({ at: ++computed })
          const first = await cache.wrap('w', compute, { ttl: 60 })
          const second = await cache.wrap('w', compute, { ttl: 60 })
          return {
            got,
            gone: (await cache.get('k')) ?? null,
            first,
            second,
            computed,
            counts: [
              await cache.increment('c', { ttl: 60 }),
              await cache.increment('c', { ttl: 60 }),
            ],
            read: [await cache.count('c'), await cache.count('none')],
          }
        }),
      ),
    )
    const { body } = await (await inApp(app))('/c')
    expect(body.ok).toEqual({
      got: { n: 1 },
      gone: null,
      first: { at: 1 },
      second: { at: 1 },
      computed: 1,
      counts: [1, 2],
      read: [2, 0],
    })
  })

  it('does not share entries between apps', async () => {
    const make = () =>
      createApp(quiet).use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => {
            const before = (await cache.get('k')) ?? null
            await cache.set('k', 1)
            return before
          }),
        ),
      )
    const a = await inApp(make())
    const b = await inApp(make())
    expect((await a('/c')).body.ok).toBeNull()
    expect((await a('/c')).body.ok).toBe(1)
    expect((await b('/c')).body.ok).toBeNull()
  })

  it('does not store an undefined result and rethrows what compute throws', async () => {
    const app = createApp(quiet).use(
      routes('/c', { public: true })
        .get(
          '/undef',
          probe(async () => {
            let n = 0
            await cache.wrap('u', () => void n++)
            await cache.wrap('u', () => void n++)
            return n
          }),
        )
        .get(
          '/throws',
          probe(() =>
            cache.wrap('x', () => {
              throw new Error('boom')
            }),
          ),
        ),
    )
    const call = await inApp(app)
    expect((await call('/c/undef')).body.ok).toBe(2)
    expect((await call('/c/throws')).body.error).toBe('boom')
  })

  it('takes a Duration string as ttl (0.3.0)', async () => {
    const app = createApp(quiet).use(
      routes('/c', { public: true }).get(
        '/',
        probe(async () => {
          await cache.set('d', 'kept', { ttl: '10m' })
          return [await cache.get('d'), await cache.increment('n', { ttl: '1m' })]
        }),
      ),
    )
    expect((await (await inApp(app))('/c')).body.ok).toEqual(['kept', 1])
  })

  it('explains a ttl that is not above zero', async () => {
    const app = createApp(quiet).use(
      routes('/c', { public: true }).get(
        '/',
        probe(() => cache.increment('k', { ttl: 0 })),
      ),
    )
    expect((await (await inApp(app))('/c')).body.error).toContain('ttl must be above zero')
  })

  it('explains a call outside a request', async () => {
    await expect(cache.get('k')).rejects.toThrow('cache.get() was called outside a request or job')
  })
})

describe('a Cache provider that fails', () => {
  const broken: CacheProvider = {
    get: async () => {
      throw new Error('down')
    },
    set: async () => {
      throw new Error('down')
    },
    delete: async () => {
      throw new Error('down')
    },
    increment: async () => {
      throw new Error('down')
    },
  }

  it('is a miss for get and wrap, a no-op for set and delete', async () => {
    const app = createApp(quiet)
      .use(withCache(broken)())
      .use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => {
            await cache.set('k', 1)
            await cache.delete('k')
            return {
              got: (await cache.get('k')) ?? null,
              wrapped: await cache.wrap('k', () => 'computed'),
            }
          }),
        ),
      )
    expect((await (await inApp(app))('/c')).body.ok).toEqual({ got: null, wrapped: 'computed' })
  })

  it('makes increment fail, because a made-up count would be wrong', async () => {
    const app = createApp(quiet)
      .use(withCache(broken)())
      .use(
        routes('/c', { public: true }).get(
          '/',
          probe(() => cache.increment('k', { ttl: 5 })),
        ),
      )
    expect((await (await inApp(app))('/c')).body.error).toBe('down')
  })

  it('says so when the provider has no increment', async () => {
    const { increment: _unused, ...plain } = broken
    const app = createApp(quiet)
      .use(withCache(plain)())
      .use(
        routes('/c', { public: true }).get(
          '/',
          probe(() => cache.increment('k', { ttl: 5 })),
        ),
      )
    expect((await (await inApp(app))('/c')).body.error).toContain(
      "provider 'test-cache' does not implement cache.increment()",
    )
  })
})

describe('rate limits with a shared Cache provider', () => {
  const build = (provider: CacheProvider) =>
    createApp({ ...quiet, security: { rateLimit: { max: 3, per: '1m' } } })
      .use(withCache(provider)())
      .use(routes('/loans', { public: true }).get('/', () => 'list'))
  const hit = (app: ReturnType<typeof build>) =>
    app.handle(new Request('http://localhost/loans')).then((r) => r.status)

  it('counts one client across two instances', async () => {
    const shared = memoryCache()
    const a = build(shared)
    const b = build(shared)
    expect([await hit(a), await hit(b), await hit(a), await hit(b)]).toEqual([200, 200, 200, 429])
  })

  it('keeps its own count when the apps share nothing', async () => {
    const a = build(memoryCache())
    const b = build(memoryCache())
    expect([await hit(a), await hit(a), await hit(a), await hit(b)]).toEqual([200, 200, 200, 200])
  })

  it('answers with the usual headers', async () => {
    const app = build(memoryCache())
    const r = await app.handle(new Request('http://localhost/loans'))
    expect(r.headers.get('ratelimit-limit')).toBe('3')
    expect(r.headers.get('ratelimit-remaining')).toBe('2')
    expect(Number(r.headers.get('ratelimit-reset'))).toBeGreaterThan(0)
  })

  const down: CacheProvider = {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
    increment: async () => {
      throw new Error('down')
    },
  }
  const buildWith = (rateLimitFallback?: 'memory' | 'allow' | 'refuse') =>
    createApp({
      ...quiet,
      security: {
        rateLimit: { max: 3, per: '1m' },
        ...(rateLimitFallback && { rateLimitFallback }),
      },
    })
      .use(withCache(down)())
      .use(routes('/loans', { public: true }).get('/', () => 'list'))

  it('counts in this process while the cache is down', async () => {
    const app = buildWith()
    expect([await hit(app), await hit(app), await hit(app), await hit(app)]).toEqual([
      200, 200, 200, 429,
    ])
  })

  it("rateLimitFallback: 'allow' lets requests through uncounted", async () => {
    const app = buildWith('allow')
    expect([await hit(app), await hit(app), await hit(app), await hit(app)]).toEqual([
      200, 200, 200, 200,
    ])
  })

  it("rateLimitFallback: 'refuse' answers 503 with Retry-After", async () => {
    const app = buildWith('refuse')
    const r = await app.handle(new Request('http://localhost/loans'))
    expect(r.status).toBe(503)
    expect(((await r.json()) as Json).code).toBe('RATE_LIMIT_UNAVAILABLE')
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('rejects an unknown rateLimitFallback', () => {
    expect(() => createApp({ security: { rateLimitFallback: 'maybe' as never } })).toThrow(
      /rateLimitFallback/,
    )
  })
})

describe('webhook replay protection with a shared Cache provider', () => {
  const SECRET = 'whsec_cache_test'
  // a delivery is remembered by its signature (the id header is not signed): one body per delivery
  const sign = (id: string, body = JSON.stringify({ type: `loan.returned.${id}` })) => ({
    body,
    headers: {
      'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
      'x-github-delivery': id,
      'content-type': 'application/json',
    },
  })
  const build = (provider: CacheProvider, fail = false) =>
    createApp(quiet)
      .use(withCache(provider)())
      .use(
        routes('/hooks', { public: true }).post(
          '/',
          ({ body }) => {
            if (fail) throw new Error('handler failed')
            return { type: body.type }
          },
          { webhook: verifyWebhook('github', SECRET), body: t.Object({ type: t.String() }) },
        ),
      )
  const deliver = async (app: ReturnType<typeof build>, id: string) => {
    const s = sign(id)
    const r = await app.handle(
      new Request('http://localhost/hooks', { method: 'POST', body: s.body, headers: s.headers }),
    )
    return { status: r.status, code: ((await r.json()) as Json)?.code as string | undefined }
  }

  it('catches a delivery that is replayed to another instance', async () => {
    const shared = memoryCache()
    const a = build(shared)
    const b = build(shared)
    expect((await deliver(a, 'd1')).status).toBe(201)
    expect(await deliver(b, 'd1')).toMatchObject({ status: 401, code: 'WEBHOOK_REPLAYED' })
    expect((await deliver(b, 'd2')).status).toBe(201)
  })

  it('forgets a delivery whose handler failed, so the retry gets through', async () => {
    const shared = memoryCache()
    const failing = build(shared, true)
    const working = build(shared)
    expect((await deliver(failing, 'd3')).status).toBe(500)
    expect((await deliver(working, 'd3')).status).toBe(201)
  })

  it('falls back to this instance memory when the cache is down', async () => {
    const down: CacheProvider = {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      increment: async () => {
        throw new Error('down')
      },
    }
    const app = build(down)
    expect((await deliver(app, 'd4')).status).toBe(201)
    expect(await deliver(app, 'd4')).toMatchObject({ status: 401, code: 'WEBHOOK_REPLAYED' })
  })
})
