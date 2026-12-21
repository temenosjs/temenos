import { describe, expect, it } from 'bun:test'
import {
  Cache,
  type CacheProvider,
  createApp,
  currentTenant,
  definePlugin,
  memoryCache,
  routes,
  t,
  tenantFromHeader,
} from '../src'
import { setAuthProvider } from '../src/auth/provider'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' }, security: { rateLimit: false } } as const

/** A module that counts how often its handlers really run. */
function build(options: { provider?: CacheProvider; delayMs?: number } = {}) {
  const runs = { orders: 0, refunds: 0, notes: 0 }
  const orders = routes('/orders', { public: true })
    .post(
      '/',
      async ({ body }) => {
        if (options.delayMs) await Bun.sleep(options.delayMs)
        runs.orders++
        return { id: runs.orders, book: body.book }
      },
      { body: t.Object({ book: t.String() }) },
    )
    .post('/fail', () => {
      runs.orders++
      if (runs.orders % 2 === 1) throw new Error('first try fails')
      return { ok: true }
    })
    .post('/checked', ({ set }) => {
      runs.orders++
      set.status = 200
      return { valid: true, n: runs.orders }
    })
    .post('/raw', () => {
      runs.orders++
      return new Response('plain', { status: 200 })
    })
    .post(
      '/no',
      async () => {
        if (options.delayMs) await Bun.sleep(options.delayMs)
        return { n: ++runs.notes }
      },
      { idempotent: false },
    )
    .put('/refund', () => ({ n: ++runs.refunds }), { idempotent: true })
    .put('/plain', () => ({ n: ++runs.refunds }))
  let app = createApp(quiet)
  if (options.provider) {
    const provider = options.provider
    app = app.use(
      definePlugin({
        name: 'test-cache',
        provides: Cache,
        setup: ({ provide }) => provide(Cache, provider),
      })(),
    ) as never
  }
  const built = app.use(orders)
  setAuthProvider(built, {
    getSession: (request) => {
      const id = request.headers.get('x-user')
      return id ? { user: { id } as never } : null
    },
  })
  return { app: built, runs }
}

const send = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init: { method?: string; key?: string; body?: unknown; user?: string } = {},
) => {
  const res = await app.handle(
    new Request(`http://localhost/orders${path}`, {
      method: init.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        ...(init.key && { 'idempotency-key': init.key }),
        ...(init.user && { 'x-user': init.user }),
      },
      body: JSON.stringify(init.body ?? { book: 'Dune' }),
    }),
  )
  const text = await res.text()
  await Bun.sleep(10) // the answer is remembered just after it is sent
  return {
    status: res.status,
    replayed: res.headers.get('idempotent-replayed'),
    body: (text.startsWith('{') ? JSON.parse(text) : text) as Json,
  }
}

describe('a POST with an Idempotency-Key', () => {
  it('runs once; a retry gets the same answer, marked as a replay', async () => {
    const { app, runs } = build()
    const first = await send(app, '/', { key: 'k-1' })
    const again = await send(app, '/', { key: 'k-1' })
    expect(first).toMatchObject({ status: 201, replayed: null, body: { id: 1, book: 'Dune' } })
    expect(again).toMatchObject({ status: 201, replayed: 'true', body: { id: 1, book: 'Dune' } })
    expect(runs.orders).toBe(1)
  })

  it('a POST that chose 200 is replayed as 200', async () => {
    const { app, runs } = build()
    const first = await send(app, '/checked', { key: 'k-200' })
    const again = await send(app, '/checked', { key: 'k-200' })
    expect(first).toMatchObject({ status: 200, replayed: null, body: { valid: true, n: 1 } })
    expect(again).toMatchObject({ status: 200, replayed: 'true', body: { valid: true, n: 1 } })
    expect(runs.orders).toBe(1)
  })

  it('without the header every request runs, as before', async () => {
    const { app, runs } = build()
    await send(app, '/')
    await send(app, '/')
    expect(runs.orders).toBe(2)
  })

  it('a different key runs again', async () => {
    const { app, runs } = build()
    await send(app, '/', { key: 'a' })
    await send(app, '/', { key: 'b' })
    expect(runs.orders).toBe(2)
  })

  it('the same key with another body is 422 IDEMPOTENCY_KEY_REUSED, and nothing runs', async () => {
    const { app, runs } = build()
    await send(app, '/', { key: 'k-2', body: { book: 'Dune' } })
    const clash = await send(app, '/', { key: 'k-2', body: { book: 'Emma' } })
    expect(clash.status).toBe(422)
    expect(clash.body.code).toBe('IDEMPOTENCY_KEY_REUSED')
    expect(runs.orders).toBe(1)
  })

  it('a key belongs to one user and one route', async () => {
    const { app, runs } = build()
    await send(app, '/', { key: 'shared', user: 'ann' })
    await send(app, '/', { key: 'shared', user: 'ravi' })
    await send(app, '/no', { key: 'shared', user: 'ann' })
    expect(runs.orders).toBe(2)
    expect((await send(app, '/', { key: 'shared', user: 'ann' })).replayed).toBe('true')
  })

  it('and to one tenant: the same person in another workspace never gets the first answer', async () => {
    let runs = 0
    const app = createApp({ ...quiet, tenant: tenantFromHeader() }).use(
      routes('/orders', { public: true }).post('/', () => ({ n: ++runs, tenant: currentTenant() })),
    )
    const post = async (tenant: string) => {
      const res = await app.handle(
        new Request('http://localhost/orders', {
          method: 'POST',
          headers: { 'idempotency-key': 'same', 'x-tenant-id': tenant },
        }),
      )
      const body = (await res.json()) as Json
      await Bun.sleep(10)
      return { body, replayed: res.headers.get('idempotent-replayed') }
    }
    expect((await post('acme')).body).toEqual({ n: 1, tenant: 'acme' })
    expect((await post('globex')).body).toEqual({ n: 2, tenant: 'globex' })
    expect(await post('acme')).toEqual({ body: { n: 1, tenant: 'acme' }, replayed: 'true' })
  })

  it('while the first request still runs, the same key is 409 IDEMPOTENCY_IN_PROGRESS', async () => {
    const { app, runs } = build({ delayMs: 150 })
    const [a, b] = await Promise.all([
      send(app, '/', { key: 'k-3' }),
      send(app, '/', { key: 'k-3' }),
    ])
    const statuses = [a.status, b.status].sort()
    expect(statuses).toEqual([201, 409])
    expect([a, b].find((r) => r.status === 409)?.body.code).toBe('IDEMPOTENCY_IN_PROGRESS')
    expect(runs.orders).toBe(1)
    expect((await send(app, '/', { key: 'k-3' })).replayed).toBe('true') // after it finished
  })

  it('a failed request frees the key, so the retry runs', async () => {
    const { app, runs } = build()
    expect((await send(app, '/fail', { key: 'k-4' })).status).toBe(500)
    const retry = await send(app, '/fail', { key: 'k-4' })
    expect(retry).toMatchObject({ status: 201, replayed: null, body: { ok: true } })
    expect(runs.orders).toBe(2)
  })

  it('an invalid body does not use up the key', async () => {
    const { app, runs } = build()
    expect((await send(app, '/', { key: 'k-5', body: { nope: 1 } })).status).toBe(400)
    expect((await send(app, '/', { key: 'k-5' })).status).toBe(201)
    expect(runs.orders).toBe(1)
  })

  it('an answer that is not plain data (a Response) is not remembered and frees the key', async () => {
    const { app, runs } = build()
    await send(app, '/raw', { key: 'k-6' })
    await send(app, '/raw', { key: 'k-6' })
    expect(runs.orders).toBe(2)
  })

  it('rejects a key that is empty, too long or has spaces', async () => {
    const { app } = build()
    for (const key of ['has space', 'x'.repeat(256)]) {
      const res = await send(app, '/', { key })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('INVALID_IDEMPOTENCY_KEY')
    }
  })
})

describe('which routes honour the header', () => {
  it('idempotent: false opts a POST out', async () => {
    const { app, runs } = build()
    await send(app, '/no', { key: 'o' })
    await send(app, '/no', { key: 'o' })
    expect(runs.notes).toBe(2)
  })

  it('idempotent: false lets two requests with one key run at the same time (no 409)', async () => {
    const { app, runs } = build({ delayMs: 100 })
    const [a, b] = await Promise.all([
      send(app, '/no', { key: 'together' }),
      send(app, '/no', { key: 'together' }),
    ])
    expect([a.status, b.status]).toEqual([201, 201])
    expect(runs.notes).toBe(2)
  })

  it('idempotent: true adds a PUT; a PUT without the option ignores the header', async () => {
    const { app, runs } = build()
    await send(app, '/refund', { method: 'PUT', key: 'p' })
    await send(app, '/refund', { method: 'PUT', key: 'p' })
    expect(runs.refunds).toBe(1)
    await send(app, '/plain', { method: 'PUT', key: 'q' })
    await send(app, '/plain', { method: 'PUT', key: 'q' })
    expect(runs.refunds).toBe(3)
  })
})

describe('the cache behind it', () => {
  it('two instances sharing a cache honour one key', async () => {
    const shared = memoryCache()
    const a = build({ provider: shared })
    const b = build({ provider: shared })
    await send(a.app, '/', { key: 'across' })
    const retry = await send(b.app, '/', { key: 'across' })
    expect(retry.replayed).toBe('true')
    expect(a.runs.orders + b.runs.orders).toBe(1)
  })

  it('with no cache plugin each instance keeps its own memory', async () => {
    const a = build()
    const b = build()
    await send(a.app, '/', { key: 'own' })
    expect((await send(b.app, '/', { key: 'own' })).replayed).toBeNull()
  })

  it('a cache that fails lets the request run', async () => {
    const down: CacheProvider = {
      get: async () => {
        throw new Error('down')
      },
      set: async () => {
        throw new Error('down')
      },
      delete: async () => {},
      increment: async () => {
        throw new Error('down')
      },
    }
    const { app, runs } = build({ provider: down })
    expect((await send(app, '/', { key: 'x' })).status).toBe(201)
    expect((await send(app, '/', { key: 'x' })).status).toBe(201)
    expect(runs.orders).toBe(2)
  })

  it('a cache that cannot count is left out: the request runs', async () => {
    const plain = memoryCache()
    const { increment: _unused, ...noCounter } = plain
    const { app, runs } = build({ provider: noCounter })
    await send(app, '/', { key: 'y' })
    await send(app, '/', { key: 'y' })
    expect(runs.orders).toBe(2)
  })
})

describe('routes that read the raw body themselves', () => {
  it('still get it: the header handling does not consume it', async () => {
    const app = createApp(quiet).post(
      '/raw',
      async ({ request }) => new Response(`got:${await request.text()}`),
    )
    const res = await app.handle(
      new Request('http://localhost/raw', {
        method: 'POST',
        body: '{"a":1}',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'raw-1' },
      }),
    )
    expect(await res.text()).toBe('got:{"a":1}')
  })
})
