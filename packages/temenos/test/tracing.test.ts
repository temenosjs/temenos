import { describe, expect, it } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  createApp,
  Database,
  definePlugin,
  type HttpError,
  http,
  job,
  NotFoundException,
  Queue,
  routes,
  type SpanAttributes,
  type TraceSpan,
  Tracing,
  transaction,
} from '../src'

interface Recorded {
  id: number
  name: string
  kind: string
  parent: number | null
  headers: Headers | undefined
  attributes: SpanAttributes
  errors: unknown[]
  failed: boolean
  ended: boolean
}

/** A tracing provider that records spans, with a current span that follows the async flow. */
function recorder() {
  const spans: Recorded[] = []
  const current = new AsyncLocalStorage<Recorded>()
  const make = (
    name: string,
    kind: string,
    attributes: SpanAttributes | undefined,
    headers?: Headers,
  ) => {
    const span: Recorded = {
      id: spans.length + 1,
      name,
      kind,
      parent: current.getStore()?.id ?? null,
      headers,
      attributes: { ...attributes },
      errors: [],
      failed: false,
      ended: false,
    }
    spans.push(span)
    const handle: TraceSpan = {
      setAttribute: (k, v) => {
        span.attributes[k] = v
      },
      recordError: (e) => {
        span.errors.push(e)
        span.failed = true
      },
      rename: (n) => {
        span.name = n
      },
      end: (o) => {
        span.ended = true
        if (o?.failed) span.failed = true
      },
    }
    return { span, handle }
  }
  const plugin = definePlugin({
    name: 'recorder',
    provides: Tracing,
    setup: ({ provide }) =>
      provide(Tracing, {
        startRequest(name, options) {
          const { span, handle } = make(
            name,
            options.kind ?? 'server',
            options.attributes,
            options.headers,
          )
          current.enterWith(span)
          return handle
        },
        async span(name, options, fn) {
          const { span, handle } = make(name, options.kind ?? 'internal', options.attributes)
          try {
            return await current.run(span, () => fn(handle))
          } catch (error) {
            handle.recordError(error)
            throw error
          } finally {
            handle.end()
          }
        },
        inject(headers) {
          const s = current.getStore()
          if (s)
            headers.set('traceparent', `00-${'a'.repeat(32)}-${String(s.id).padStart(16, '0')}-01`)
        },
        active() {
          const s = current.getStore()
          return s ? { traceId: 'a'.repeat(32), spanId: String(s.id).padStart(16, '0') } : undefined
        },
      }),
  })
  return { spans, plugin: plugin() }
}

function fakeDatabase() {
  return definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        transaction: async (fn) => fn({}),
        ping: async () => {},
      }),
  })()
}

const quiet = { logger: { level: 'silent' as const } }
const get = (
  app: { handle: (r: Request) => Promise<Response> },
  path: string,
  headers?: Record<string, string>,
) => app.handle(new Request(`http://localhost${path}`, { headers }))

describe('tracing', () => {
  it('traces a request: named after the route, with the status; a visitor does not choose the trace', async () => {
    const t = recorder()
    const app = createApp(quiet)
      .use(t.plugin)
      .use(routes('/loans', { public: true }).get('/:id', ({ params }) => ({ id: params.id })))
    await get(app, '/loans/1') // plugins start on the first request through handle(): not traced
    t.spans.length = 0
    const traceparent = `00-${'b'.repeat(32)}-${'c'.repeat(16)}-01`
    const res = await get(app, '/loans/7', { traceparent })
    expect(res.status).toBe(200)
    await Bun.sleep(5)
    expect(t.spans).toHaveLength(1)
    const [span] = t.spans as [Recorded]
    expect(span).toMatchObject({
      name: 'GET /loans/:id',
      kind: 'server',
      ended: true,
      failed: false,
      attributes: {
        'http.route': '/loans/:id',
        'http.response.status_code': 200,
        'url.path': '/loans/7',
      },
    })
    // only another service of the system (a valid service token) continues its trace here
    expect(span.headers?.get('traceparent')).toBeNull()
  })

  it('a 404 is not a failed span, an unhandled exception is, and log lines carry the trace ids', async () => {
    const t = recorder()
    const lines: string[] = []
    const app = createApp({ logger: { level: 'info' } })
      .use(t.plugin)
      .use(
        routes('/x', { public: true })
          .get('/missing', () => {
            throw new NotFoundException('no such book')
          })
          .get('/boom', () => {
            throw new Error('database exploded')
          }),
      )
    const write = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string) => {
      lines.push(String(chunk))
      return true
    }) as typeof process.stdout.write
    try {
      await get(app, '/x/missing')
      t.spans.length = 0
      await get(app, '/x/missing')
      await get(app, '/x/boom')
      await Bun.sleep(5)
    } finally {
      process.stdout.write = write
    }
    const [missing, boom] = t.spans as [Recorded, Recorded]
    expect(missing).toMatchObject({
      failed: false,
      attributes: { 'http.response.status_code': 404 },
    })
    expect(boom).toMatchObject({ failed: true, attributes: { 'http.response.status_code': 500 } })
    expect((boom.errors[0] as Error).message).toBe('database exploded')
    const logged = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === 'request')
    expect(logged.at(-1)).toMatchObject({ traceId: 'a'.repeat(32) })
    expect(typeof logged.at(-1).spanId).toBe('string')
  })

  it('an outgoing http call is a client span inside the request and sends traceparent', async () => {
    const seen: (string | null)[] = []
    const target = Bun.serve({
      port: 0,
      fetch: (req) => {
        seen.push(req.headers.get('traceparent'))
        return new Response(req.url.endsWith('/bad') ? 'no' : 'ok', {
          status: req.url.endsWith('/bad') ? 502 : 200,
        })
      },
    })
    try {
      const t = recorder()
      const app = createApp(quiet)
        .use(t.plugin)
        .use(
          routes('/x', { public: true }).get('/call', async () => {
            await http.get(`http://localhost:${target.port}/ok?secret=1`)
            const failed = await http
              .get(`http://localhost:${target.port}/bad`, { retry: false })
              .catch((e: HttpError) => e.status)
            return { failed }
          }),
        )
      await get(app, '/x/call')
      t.spans.length = 0
      seen.length = 0
      expect(await (await get(app, '/x/call')).json()).toEqual({ failed: 502 })
      await Bun.sleep(5)
      const [server, ok, bad] = t.spans as [Recorded, Recorded, Recorded]
      expect(server.kind).toBe('server')
      expect(ok).toMatchObject({
        name: 'HTTP GET',
        kind: 'client',
        parent: server.id,
        ended: true,
        failed: false,
        attributes: {
          'http.request.method': 'GET',
          'server.address': 'localhost',
          'http.response.status_code': 200,
        },
      })
      expect(String(ok.attributes['url.full'])).not.toContain('secret') // the query can hold tokens
      expect(bad).toMatchObject({ failed: true, attributes: { 'http.response.status_code': 502 } })
      expect(seen[0]).toBe(`00-${'a'.repeat(32)}-${String(ok.id).padStart(16, '0')}-01`)
    } finally {
      target.stop(true)
    }
  })

  it('a database transaction is a span inside the request, and a failing one is recorded', async () => {
    const t = recorder()
    const app = createApp(quiet)
      .use(fakeDatabase())
      .use(t.plugin)
      .use(
        routes('/x', { public: true })
          .get('/ok', () => transaction(async () => 'done'))
          .get('/fail', async () => {
            await transaction(async () => {
              throw new Error('constraint')
            })
          }),
      )
    await get(app, '/x/ok')
    t.spans.length = 0
    await get(app, '/x/ok')
    await get(app, '/x/fail')
    await Bun.sleep(5)
    const names = t.spans.map((s) => s.name)
    expect(names).toEqual(['GET /x/ok', 'db.transaction', 'GET /x/fail', 'db.transaction'])
    expect(t.spans[1]).toMatchObject({ parent: t.spans[0]?.id, failed: false, ended: true })
    expect(t.spans[3]).toMatchObject({ parent: t.spans[2]?.id, failed: true })
  })

  it('a job run is a consumer span, failed when the handler throws', async () => {
    const t = recorder()
    const handlers = new Map<string, (p: unknown) => Promise<void>>()
    const queue = definePlugin({
      name: 'fake-queue',
      provides: Queue,
      setup: ({ provide }) =>
        provide(Queue, {
          add: async () => {},
          process: async (name, handler) => void handlers.set(name, handler as never),
          cancel: async () => {},
        }),
    })()
    const ok = job('send-reminder', async (_p: { n: number }) => {})
    const bad = job('send-fine', async (_p: { n: number }) => {
      throw new Error('mail is down')
    })
    const app = createApp(quiet)
      .use(queue)
      .use(t.plugin)
      .use(ok)
      .use(bad)
      .get('/ping', () => 'pong')
    await get(app, '/ping')
    t.spans.length = 0
    await handlers.get('send-reminder')?.({ n: 1 })
    await expect(handlers.get('send-fine')?.({ n: 1 })).rejects.toThrow('mail is down')
    expect(t.spans.map((s) => [s.name, s.kind, s.failed, s.ended])).toEqual([
      ['job send-reminder', 'consumer', false, true],
      ['job send-fine', 'consumer', true, true],
    ])
    expect(t.spans[0]?.attributes['job.name']).toBe('send-reminder')
  })

  it('with no tracing provider everything works and nothing is added', async () => {
    const app = createApp(quiet)
      .use(fakeDatabase())
      .use(
        routes('/x', { public: true }).get('/ok', async () => ({
          v: await transaction(async () => 1),
        })),
      )
    const res = await get(app, '/x/ok')
    expect(await res.json()).toEqual({ v: 1 })
  })
})
