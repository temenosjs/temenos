import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { RedisClient } from 'bun'
import type { AnyElysia } from 'elysia'
import { Cache, cache, createApp, routes, t, verifyWebhook } from 'temenos'
import { cacheContract, startProvider } from 'temenos/testing/contracts'
import { redis } from '../src'

const URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379'
const admin = new RedisClient(URL, { enableOfflineQueue: false })
const reachable = await admin.connect().then(
  () => true,
  () => false,
)
if (!reachable) console.warn('redis tests skipped: run `docker compose up -d redis`')

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' as const } }
const PREFIX = `t${Math.random().toString(36).slice(2, 8)}:`
const running: { stop(force?: boolean): unknown }[] = []

const probe = (fn: () => Promise<unknown>) => async () => {
  try {
    return { ok: (await fn()) ?? null }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

/** An app on a real port, started so the plugin connects. */
async function start(
  options: Parameters<typeof redis>[0] = {},
  add: (a: AnyElysia) => AnyElysia = (a) => a,
) {
  const app = (add(base(options)) as ReturnType<typeof base>).listen(0)
  running.push(app)
  // wait for plugin start
  await fetch(`http://localhost:${app.server?.port}/loans/ping`)
  const url = `http://localhost:${app.server?.port}`
  return {
    app,
    get: (path: string) =>
      fetch(`${url}${path}`).then(async (r) => {
        const text = await r.text()
        return { status: r.status, body: (text.startsWith('{') ? JSON.parse(text) : text) as Json }
      }),
  }
}
const base = (options: Parameters<typeof redis>[0] = {}) =>
  createApp({ ...quiet, security: { rateLimit: { max: 3, per: '1m' } } })
    .use(redis({ url: URL, prefix: PREFIX, ...options }))
    .use(
      routes('/loans', { public: true })
        .get('/ping', () => ({ ok: true }), { rateLimit: false })
        .get('/', () => 'list'),
    )

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
  if (reachable) {
    const keys = (await admin.send('KEYS', [`${PREFIX}*`])) as string[]
    if (keys.length) await admin.del(...keys)
  }
})
afterAll(() => admin.close())

describe.skipIf(!reachable)('@temenosjs/redis against a real Redis', () => {
  it('stores JSON with a ttl, reads it back, deletes it', async () => {
    const { get } = await start({}, (a) =>
      a.use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => {
            await cache.set('book', { title: 'Dune', copies: [1, 2] }, { ttl: 30 })
            const stored = await cache.get('book')
            const ttl = await admin.send('PTTL', [`${PREFIX}book`])
            await cache.delete('book')
            return {
              stored,
              ttlSet: ttl > 0 && ttl <= 30_000,
              after: (await cache.get('book')) ?? null,
            }
          }),
        ),
      ),
    )
    expect((await get('/c')).body.ok).toEqual({
      stored: { title: 'Dune', copies: [1, 2] },
      ttlSet: true,
      after: null,
    })
  })

  it('wraps: computes once, then serves from Redis', async () => {
    let computed = 0
    const { get } = await start({}, (a) =>
      a.use(
        routes('/c', { public: true }).get(
          '/',
          probe(() => cache.wrap('catalog', () => ({ n: ++computed }), { ttl: 30 })),
        ),
      ),
    )
    await get('/c')
    expect((await get('/c')).body.ok).toEqual({ n: 1 })
    expect(computed).toBe(1)
  })

  it('increments atomically across concurrent calls and sets the expiry on the first only', async () => {
    const { get } = await start({}, (a) =>
      a.use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => {
            const counts = await Promise.all(
              Array.from({ length: 20 }, () => cache.increment('hits', { ttl: 30 })),
            )
            return {
              counts: [...counts].sort((x, y) => x - y),
              ttl: await admin.send('TTL', [`${PREFIX}hits`]),
              // read back without changing it (sliding rate-limit windows)
              read: [await cache.count('hits'), await cache.count('never')],
            }
          }),
        ),
      ),
    )
    const { counts, ttl, read } = (await get('/c')).body.ok
    expect(read).toEqual([20, 0])
    expect(counts).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(30)
  })

  it('shares the rate limit between two instances', async () => {
    const a = await start()
    const b = await start()
    // windows are aligned to the clock (every instance ends them at the same moment): start well
    // inside one, or the fourth request may land in the next minute and pass
    const intoMinute = Date.now() % 60_000
    if (intoMinute > 55_000) await Bun.sleep(60_000 - intoMinute + 50)
    const statuses = [
      (await a.get('/loans')).status,
      (await b.get('/loans')).status,
      (await a.get('/loans')).status,
      (await b.get('/loans')).status,
    ]
    expect(statuses).toEqual([200, 200, 200, 429])
  }, 15_000)

  it('catches a webhook replayed to the other instance', async () => {
    const SECRET = 'whsec_redis_test'
    const id = `d-${Math.random().toString(36).slice(2)}`
    // a delivery is remembered by its signature, so each run needs a body of its own
    const body = JSON.stringify({ type: `loan.returned.${id}` })
    const headers = {
      'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
      'x-github-delivery': id,
      'content-type': 'application/json',
    }
    const hooked = (a: AnyElysia) =>
      a.use(
        routes('/hooks', { public: true }).post('/', () => ({ ok: true }), {
          webhook: verifyWebhook('github', SECRET),
          body: t.Object({ type: t.String() }),
          rateLimit: false,
        }),
      )
    const a = await start({}, hooked)
    const b = await start({}, hooked)
    const send = (s: typeof a) =>
      fetch(`http://localhost:${s.app.server?.port}/hooks`, { method: 'POST', body, headers }).then(
        async (r) => ({ status: r.status, code: ((await r.json()) as Json)?.code }),
      )
    expect((await send(a)).status).toBe(201)
    expect(await send(b)).toEqual({ status: 401, code: 'WEBHOOK_REPLAYED' })
  })

  it('honours one Idempotency-Key across two instances', async () => {
    let runs = 0
    const orders = (a: AnyElysia) =>
      a.use(
        routes('/orders', { public: true }).post('/', () => ({ id: ++runs }), { rateLimit: false }),
      )
    const a = await start({}, orders)
    const b = await start({}, orders)
    const post = (s: typeof a, key: string) =>
      fetch(`http://localhost:${s.app.server?.port}/orders`, {
        method: 'POST',
        headers: { 'idempotency-key': key, 'content-type': 'application/json' },
        body: '{}',
      }).then(async (r) => ({
        replayed: r.headers.get('idempotent-replayed'),
        body: (await r.json()) as Json,
      }))
    const key = `k-${Math.random().toString(36).slice(2)}`
    expect(await post(a, key)).toEqual({ replayed: null, body: { id: 1 } })
    await Bun.sleep(50) // the answer is remembered just after it is sent
    expect(await post(b, key)).toEqual({ replayed: 'true', body: { id: 1 } })
    expect(runs).toBe(1)
  })

  it('keeps apps apart with a prefix', async () => {
    const one = await start({ prefix: `${PREFIX}one:` }, (a) =>
      a.use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => {
            await cache.set('k', 1)
          }),
        ),
      ),
    )
    await one.get('/c')
    const two = await start({ prefix: `${PREFIX}two:` }, (a) =>
      a.use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => (await cache.get('k')) ?? null),
        ),
      ),
    )
    expect((await two.get('/c')).body.ok).toBeNull()
  })
})

describe('when Redis is not reachable', () => {
  const DEAD = 'redis://localhost:1' // nothing listens here
  const handle = (app: { handle: (r: Request) => Response | Promise<Response> }, path: string) =>
    app.handle(new Request(`http://localhost${path}`))
  const withRoute = (a: ReturnType<typeof createApp>) =>
    a.use(
      routes('/c', { public: true }).get(
        '/',
        probe(async () => {
          await cache.set('k', { n: 1 })
          return { got: await cache.get('k'), count: await cache.increment('c', { ttl: 5 }) }
        }),
      ),
    )

  it('stops the app from starting by default', async () => {
    const app = withRoute(createApp(quiet).use(redis({ url: DEAD, timeout: 100 })) as never)
    expect((await handle(app as never, '/c')).status).toBe(500)
  })

  it('carries on with an in-memory cache when optional', async () => {
    const app = withRoute(
      createApp(quiet).use(redis({ url: DEAD, optional: true, timeout: 100 })) as never,
    )
    const r = await handle(app as never, '/c')
    expect(((await r.json()) as Json).ok).toEqual({ got: { n: 1 }, count: 1 })
  })

  it('needs a connection string', async () => {
    const saved = process.env.REDIS_URL
    delete process.env.REDIS_URL
    try {
      const app = createApp(quiet).use(redis())
      const r = await app.handle(new Request('http://localhost/x'))
      expect(r.status).toBe(500)
    } finally {
      if (saved !== undefined) process.env.REDIS_URL = saved
    }
  })
})

if (reachable) {
  cacheContract('@temenosjs/redis', async () => {
    const { provider, stop } = await startProvider(redis({ url: URL, prefix: PREFIX }), Cache)
    return { provider, stop }
  })
}

describe.skipIf(!reachable)('@temenosjs/redis in /ready', () => {
  it('is listed as healthy while Redis answers', async () => {
    const app = createApp(quiet).use(redis({ url: URL, prefix: PREFIX }))
    const res = await app.handle(new Request('http://localhost/ready'))
    expect(res.status).toBe(200)
    expect(((await res.json()) as Json).checks).toEqual([{ plugin: 'redis', ok: true }])
    await (app as unknown as { stop(): Promise<void> }).stop()
  })
})
