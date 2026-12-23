import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace'
import { createApp, Database, definePlugin, http, job, Queue, routes, transaction } from 'temenos'
import { signServiceToken } from '../../../packages/temenos/src/services/token'
import { opentelemetry } from '../src'

const quiet = { logger: { level: 'silent' as const } }
const get = (
  app: { handle: (r: Request) => Promise<Response> },
  path: string,
  headers?: Record<string, string>,
) => app.handle(new Request(`http://localhost${path}`, { headers }))

/** Everything a collector would receive of these spans, as one text. */
const sent = (spans: ReadableSpan[]) =>
  JSON.stringify(
    spans.map((span) => ({
      name: span.name,
      attributes: span.attributes,
      status: span.status,
      events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
    })),
  )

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

/** A failed query as the data layer reports it: the statement, the values, and the driver's error. */
function failedQuery() {
  const driver = Object.assign(
    new Error('duplicate key value violates unique constraint "members_email_key"'),
    {
      code: '23505',
      severity: 'ERROR',
      detail: 'Key (email)=(ann@example.com) already exists.',
      constraint: 'members_email_key',
    },
  )
  return Object.assign(
    new Error('Failed query: insert into members (email) values ($1)\nparams: ann@example.com', {
      cause: driver,
    }),
    { params: ['ann@example.com'] },
  )
}

describe('what a span holds of an error', () => {
  it('a failed transaction, job and outgoing call record the cleaned error, as the request span does', async () => {
    const exporter = new InMemorySpanExporter()
    const target = Bun.serve({ port: 0, fetch: () => new Response('no', { status: 502 }) })
    const fine = job('audit2-send-fine', async (_payload: { n: number }) => {
      throw failedQuery()
    })
    let run: ((payload: unknown) => Promise<void>) | undefined
    const queue = definePlugin({
      name: 'audit2-queue',
      provides: Queue,
      setup: ({ provide }) =>
        provide(Queue, {
          add: async () => {},
          cancel: async () => {},
          process: async (_job, handler) => {
            run = async (payload) => handler(payload, { attempt: 1 })
          },
        }),
    })()
    try {
      const app = createApp(quiet)
        .use(opentelemetry({ exporter }))
        .use(fakeDatabase())
        .use(queue)
        .use(fine)
        .use(
          routes('/loans', { public: true })
            .get('/save', () =>
              transaction(async () => {
                throw failedQuery()
              }),
            )
            .get('/call', async () => {
              await http.get(`http://localhost:${target.port}/fines`, { retry: false })
              return 'done'
            }),
        )
      await get(app, '/loans/call').catch(() => undefined)
      await Bun.sleep(10)
      exporter.reset()
      expect((await get(app, '/loans/save')).status).toBe(500)
      await get(app, '/loans/call')
      expect(run).toBeDefined()
      await run?.({ n: 1 }).catch(() => undefined)
      await Bun.sleep(10)
      const spans = exporter.getFinishedSpans()
      const names = spans.map((span) => span.name)
      expect(names).toContain('db.transaction')
      expect(names).toContain('GET /loans/save')
      const failed = spans.filter((span) => span.events.some((event) => event.name === 'exception'))
      expect(failed.map((span) => span.name)).toContain('db.transaction')
      expect(failed.map((span) => span.name)).toContain('job audit2-send-fine')
      const text = sent(spans)
      expect(text).not.toContain('ann@example.com')
      expect(text).toContain('Failed query: insert into members (email) values ($1)')
    } finally {
      await target.stop(true)
    }
  })

  it('the caller still gets the error as it was thrown', async () => {
    const exporter = new InMemorySpanExporter()
    let caught: unknown
    const thrown = failedQuery()
    const app = createApp(quiet)
      .use(opentelemetry({ exporter }))
      .use(fakeDatabase())
      .use(
        routes('/loans', { public: true }).get('/save', async () => {
          try {
            await transaction(async () => {
              throw thrown
            })
          } catch (error) {
            caught = error
          }
          return 'done'
        }),
      )
    await get(app, '/loans/save')
    expect(caught).toBe(thrown)
    expect((caught as Error).message).toContain('ann@example.com')
  })
})

describe('the path on a request span', () => {
  it('has the value of a hidden route parameter replaced, as the request line has', async () => {
    const exporter = new InMemorySpanExporter()
    const app = createApp(quiet)
      .use(opentelemetry({ exporter }))
      .use(
        routes('/members', { public: true })
          .get('/reset/:token', () => 'ok')
          .get('/:id/loans', () => 'ok'),
      )
    await get(app, '/members/7/loans')
    await Bun.sleep(10)
    exporter.reset()
    await get(app, '/members/reset/one-time-value-71')
    await get(app, '/members/7/loans')
    await Bun.sleep(10)
    const [reset, loans] = exporter.getFinishedSpans() as [ReadableSpan, ReadableSpan]
    expect(sent([reset, loans])).not.toContain('one-time-value-71')
    expect(reset.attributes['url.path']).toBe('/members/reset/[REDACTED]')
    expect(reset.attributes['http.route']).toBe('/members/reset/:token')
    expect(loans.attributes['url.path']).toBe('/members/7/loans')
  })
})

describe('trace context sent by a caller', () => {
  const SECRET = 'audit2-service-secret-0123456789abcdef'
  const before = process.env.SERVICE_SECRET
  beforeAll(() => {
    process.env.SERVICE_SECRET = SECRET
  })
  afterAll(() => {
    if (before === undefined) delete process.env.SERVICE_SECRET
    else process.env.SERVICE_SECRET = before
  })
  const sampled = `00-${'b'.repeat(32)}-${'c'.repeat(16)}-01`
  const unsampled = `00-${'d'.repeat(32)}-${'e'.repeat(16)}-00`

  const build = (options: Parameters<typeof opentelemetry>[0], seen: Headers[] = []) => {
    const target = Bun.serve({
      port: 0,
      fetch: (request) => {
        seen.push(request.headers)
        return new Response('ok')
      },
    })
    const app = createApp({ ...quiet, service: { name: 'loans' } })
      .use(opentelemetry(options))
      .use(
        routes('/loans', { public: true })
          .get('/', () => 'ok')
          .get('/call', async () => {
            await http.get(`http://localhost:${target.port}/fines`)
            return 'done'
          }),
      )
    return { app, target }
  }

  it('from a visitor: a new trace, sampled by the app, and nothing of theirs is passed on', async () => {
    const exporter = new InMemorySpanExporter()
    const seen: Headers[] = []
    const { app, target } = build({ exporter }, seen)
    try {
      await get(app, '/loans')
      await Bun.sleep(10)
      exporter.reset()
      seen.length = 0
      await get(app, '/loans/call', { traceparent: sampled, tracestate: 'vendor=theirs' })
      await get(app, '/loans', { traceparent: unsampled })
      await Bun.sleep(10)
      const spans = exporter.getFinishedSpans()
      const servers = spans.filter((span) => span.kind === 1)
      // the request marked "not sampled" by its sender is traced all the same
      expect(servers).toHaveLength(2)
      for (const span of servers) {
        expect(span.spanContext().traceId).not.toBe('b'.repeat(32))
        expect(span.spanContext().traceId).not.toBe('d'.repeat(32))
        expect(span.parentSpanContext).toBeUndefined()
      }
      expect(seen[0]?.get('traceparent')).not.toContain('b'.repeat(32))
      expect(seen[0]?.get('tracestate')).toBeNull()
    } finally {
      await target.stop(true)
    }
  })

  it('from a visitor, with sampling off: their flag does not turn tracing on', async () => {
    const exporter = new InMemorySpanExporter()
    const { app, target } = build({ exporter, sampleRate: 0 })
    try {
      await get(app, '/loans', { traceparent: sampled })
      await get(app, '/loans', { traceparent: sampled })
      await Bun.sleep(10)
      expect(exporter.getFinishedSpans()).toHaveLength(0)
    } finally {
      await target.stop(true)
    }
  })

  it('from another service of the system (a valid service token): its trace is continued', async () => {
    const exporter = new InMemorySpanExporter()
    const { app, target } = build({ exporter })
    try {
      await get(app, '/loans')
      await Bun.sleep(10)
      exporter.reset()
      const token = signServiceToken(
        { from: 'members', to: 'loans', user: null },
        Buffer.from(SECRET),
      )
      await get(app, '/loans', { traceparent: sampled, 'x-service-token': token })
      // a token that does not verify gives no say over the trace (and the request is refused)
      await get(app, '/loans', { traceparent: unsampled, 'x-service-token': `${token}x` })
      await Bun.sleep(10)
      const servers = exporter.getFinishedSpans().filter((span) => span.kind === 1)
      expect(servers[0]?.spanContext().traceId).toBe('b'.repeat(32))
      expect(servers[0]?.parentSpanContext?.spanId).toBe('c'.repeat(16))
      for (const span of servers.slice(1)) {
        expect(span.spanContext().traceId).not.toBe('d'.repeat(32))
      }
    } finally {
      await target.stop(true)
    }
  })

  it('from anyone, when the app says its callers are trusted (trustIncomingTrace)', async () => {
    const exporter = new InMemorySpanExporter()
    const { app, target } = build({ exporter, trustIncomingTrace: true })
    try {
      await get(app, '/loans')
      await Bun.sleep(10)
      exporter.reset()
      await get(app, '/loans', { traceparent: sampled })
      await Bun.sleep(10)
      const [span] = exporter.getFinishedSpans()
      expect(span?.spanContext().traceId).toBe('b'.repeat(32))
    } finally {
      await target.stop(true)
    }
  })
})
