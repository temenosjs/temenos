import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, definePlugin, routes } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { HEALTH_TIMEOUT_MS, registryOf } from '../src/plugins/registry'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const base = { logger: { level: 'silent' } } as const

const loans = routes('/loans', { public: true })
  .get('/', () => 'list')
  .get('/:id', ({ params }) => ({ id: params.id }))
  .get('/boom', () => {
    throw new Error('database is down')
  })

const get = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  headers = {},
) => app.handle(new Request(`http://localhost${path}`, { headers }))

const withHealth = (name: string, health: () => unknown) =>
  definePlugin({ name, health, setup: () => {} })

const saved = process.env.NODE_ENV
afterEach(() => {
  if (saved === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = saved
  delete process.env.METRICS_TOKEN
})

describe('/health', () => {
  it('answers 200 while the process runs, with no login', async () => {
    const res = await get(createApp(base), '/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })

  it('can be moved, turned off, or protected with a token', async () => {
    expect(
      (await get(createApp({ ...base, ops: { health: { path: '/up' } } }), '/up')).status,
    ).toBe(200)
    expect((await get(createApp({ ...base, ops: { health: false } }), '/health')).status).toBe(404)
    const guarded = createApp({ ...base, ops: { health: { token: 'probe-token-1' } } })
    expect((await get(guarded, '/health')).status).toBe(401)
    expect((await get(guarded, '/health', { authorization: 'Bearer wrong-token' })).status).toBe(
      401,
    )
    expect((await get(guarded, '/health', { authorization: 'Bearer probe-token-1' })).status).toBe(
      200,
    )
  })

  it('is outside the rate limit, so probes are never refused', async () => {
    const app = createApp({ ...base, security: { rateLimit: { max: 2, per: '1m' } } }).use(loans)
    for (let i = 0; i < 6; i++) expect((await get(app, '/health')).status).toBe(200)
    expect((await get(app, '/loans')).status).toBe(200)
    expect((await get(app, '/loans')).status).toBe(200)
    expect((await get(app, '/loans')).status).toBe(429)
  })

  it('is hidden from the API reference', async () => {
    const app = createApp({ ...base, docs: { enabled: true } })
    const spec = (await (await get(app, '/docs/json')).json()) as Json
    expect(Object.keys(spec.paths ?? {})).not.toContain('/health')
  })
})

describe('/ready', () => {
  it('answers 200 with each plugin check', async () => {
    const app = createApp(base).use(withHealth('db', () => true)())
    const res = await get(app, '/ready')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', checks: [{ plugin: 'db', ok: true }] })
  })

  it('answers 503 naming the plugin that failed, with the reason outside production', async () => {
    const app = createApp(base)
      .use(withHealth('db', () => true)())
      .use(
        withHealth('mailer', () => {
          throw new Error('connect ECONNREFUSED 10.0.0.5:25')
        })(),
      )
    const res = await get(app, '/ready')
    expect(res.status).toBe(503)
    expect(((await res.json()) as Json).checks).toEqual([
      { plugin: 'db', ok: true },
      { plugin: 'mailer', ok: false, error: 'connect ECONNREFUSED 10.0.0.5:25' },
    ])
  })

  it('does not show the reason in production', async () => {
    process.env.NODE_ENV = 'production'
    const app = createApp({ ...base, docs: { enabled: false } }).use(
      withHealth('mailer', () => false)(),
    )
    const body = (await (await get(app, '/ready')).json()) as Json
    expect(body.checks).toEqual([{ plugin: 'mailer', ok: false }])
  })

  it('counts a health check that hangs as failing, without hanging /ready (ADR-129)', async () => {
    const app = createApp(base)
      .use(withHealth('database', () => new Promise(() => {}))())
      .use(withHealth('cache', () => true)())
    const started = performance.now()
    const res = await get(app, '/ready')
    expect(performance.now() - started).toBeLessThan(HEALTH_TIMEOUT_MS + 1000)
    expect(res.status).toBe(503)
    const body = (await res.json()) as Json
    expect(body.checks).toEqual([
      {
        plugin: 'database',
        ok: false,
        error: `the health check did not answer within ${HEALTH_TIMEOUT_MS} ms`,
      },
      { plugin: 'cache', ok: true },
    ])
  })

  it('gives a plugin its context in the health check', async () => {
    let seen: unknown
    const plugin = definePlugin({
      name: 'ctx',
      health: (ctx) => {
        seen = ctx.name
      },
      setup: () => {},
    })
    await get(createApp(base).use(plugin()), '/ready')
    expect(seen).toBe('ctx')
  })

  it('answers 503 once shutdown began, and can be turned off', async () => {
    const app = createApp(base)
    const registry = registryOf(app)
    if (registry) registry.stopping = true
    const res = await get(app, '/ready')
    expect(res.status).toBe(503)
    expect(((await res.json()) as Json).status).toBe('stopping')
    expect((await get(createApp({ ...base, ops: { ready: false } }), '/ready')).status).toBe(404)
  })
})

describe('/metrics', () => {
  const metricsApp = (ops: object = { metrics: true }) =>
    createApp({ ...base, ops, security: { rateLimit: false } }).use(loans)
  // Elysia runs `afterResponse` just after the response is sent: give it a moment before scraping
  const text = async (app: Parameters<typeof get>[0], headers = {}) => {
    await Bun.sleep(20)
    return (await get(app, '/metrics', headers)).text()
  }

  it('is off unless asked for', async () => {
    expect((await get(createApp(base), '/metrics')).status).toBe(404)
  })

  it('counts the status of a returned Response or status(), not 200', async () => {
    const app = createApp({ ...base, ops: { metrics: true }, security: { rateLimit: false } }).use(
      routes('/books', { public: true })
        .get('/gone', () => new Response(null, { status: 404 }))
        .get('/teapot', ({ status }) => status(418, 'short and stout')),
    )
    await get(app, '/books/gone')
    await get(app, '/books/teapot')
    const body = await text(app)
    expect(body).toContain('http_requests_total{method="GET",route="/books/gone",status="404"} 1')
    expect(body).toContain('http_requests_total{method="GET",route="/books/teapot",status="418"} 1')
  })

  it('counts requests by method, route pattern and status, not by raw path', async () => {
    const app = metricsApp()
    await get(app, '/loans')
    await get(app, '/loans/7')
    await get(app, '/loans/8')
    await get(app, '/nothing-here/123')
    const body = await text(app)
    expect(body).toContain('# TYPE http_requests_total counter')
    expect(body).toContain('http_requests_total{method="GET",route="/loans/",status="200"} 1')
    expect(body).toContain('http_requests_total{method="GET",route="/loans/:id",status="200"} 2')
    expect(body).toContain('http_requests_total{method="GET",route="unmatched",status="404"} 1')
    expect(body).not.toContain('/loans/7')
    expect(body).not.toContain('nothing-here')
  })

  it('counts server errors per route and records latency buckets', async () => {
    const app = metricsApp()
    await get(app, '/loans/boom')
    const body = await text(app)
    expect(body).toContain('http_request_errors_total{method="GET",route="/loans/boom"} 1')
    expect(body).toContain('http_requests_total{method="GET",route="/loans/boom",status="500"} 1')
    expect(body).toMatch(
      /http_request_duration_seconds_bucket\{method="GET",route="\/loans\/boom",le="10"\} 1/,
    )
    expect(body).toContain(
      'http_request_duration_seconds_bucket{method="GET",route="/loans/boom",le="+Inf"} 1',
    )
    expect(body).toMatch(
      /http_request_duration_seconds_count\{method="GET",route="\/loans\/boom"\} 1/,
    )
  })

  it('does not count its own routes, and reports requests in flight and the process', async () => {
    const app = metricsApp()
    await get(app, '/health')
    await get(app, '/metrics')
    const body = await text(app)
    expect(body).not.toContain('route="/health"')
    expect(body).not.toContain('route="/metrics"')
    expect(body).toContain('http_requests_in_flight 1') // this scrape itself
    expect(body).toMatch(/process_resident_memory_bytes \d+/)
    expect(body).toMatch(/process_uptime_seconds [\d.]+/)
    expect(body).toMatch(/process_cpu_seconds_total [\d.]+/)
  })

  it('needs a bearer token when one is set, by option or METRICS_TOKEN', async () => {
    const own = metricsApp({ metrics: { token: 'scrape-token-1' } })
    expect((await get(own, '/metrics')).status).toBe(401)
    expect((await get(own, '/metrics', { authorization: 'Bearer scrape-token-1' })).status).toBe(
      200,
    )

    process.env.METRICS_TOKEN = 'from-the-env-1'
    const env = metricsApp()
    expect((await get(env, '/metrics')).status).toBe(401)
    expect((await get(env, '/metrics', { authorization: 'Bearer from-the-env-1' })).status).toBe(
      200,
    )
  })

  it('can be moved to another path', async () => {
    const app = metricsApp({ metrics: { path: '/internal/metrics' } })
    expect((await get(app, '/internal/metrics')).status).toBe(200)
    expect((await get(app, '/metrics')).status).toBe(404)
  })

  it('answers in the Prometheus text format', async () => {
    const res = await get(metricsApp(), '/metrics')
    expect(res.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8')
  })
})

describe('configuration', () => {
  it('rejects a path that is not a path', () => {
    expect(() => createApp({ ops: { health: { path: 'health' } } })).toThrow(TemenosConfigError)
    expect(() => createApp({ ops: { ready: { path: '/ready/' } } })).toThrow('must not end with')
  })

  it('rejects a short token and two routes on one path', () => {
    expect(() => createApp({ ops: { metrics: { token: 'short' } } })).toThrow(
      'at least 8 characters',
    )
    expect(() => createApp({ ops: { health: { path: '/x' }, ready: { path: '/x' } } })).toThrow(
      "share the path '/x'",
    )
  })
})
