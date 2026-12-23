import { describe, expect, it, spyOn } from 'bun:test'
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs'
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace'
import {
  createApp,
  definePlugin,
  http,
  job,
  logger,
  NotFoundException,
  Queue,
  routes,
} from 'temenos'
import { opentelemetry } from '../src'

const quiet = { logger: { level: 'silent' as const } }
const get = (
  app: { handle: (r: Request) => Promise<Response> },
  path: string,
  headers?: Record<string, string>,
) => app.handle(new Request(`http://localhost${path}`, { headers }))

const traceparent = `00-${'b'.repeat(32)}-${'c'.repeat(16)}-01`
const SERVER = 1
const CLIENT = 2
const CONSUMER = 4
const parentOf = (span: ReadableSpan) => span.parentSpanContext?.spanId

describe('@temenosjs/opentelemetry', () => {
  it('a request is a server span in the caller trace, named after the route, with status and resource', async () => {
    const exporter = new InMemorySpanExporter()
    const app = createApp(quiet)
      .use(
        opentelemetry({
          exporter,
          serviceName: 'library-api',
          serviceVersion: '1.2.3',
          trustIncomingTrace: true,
        }),
      )
      .use(routes('/loans', { public: true }).get('/:id', ({ params }) => ({ id: params.id })))
    await get(app, '/loans/1')
    await Bun.sleep(10) // the warm-up request's span ends just after its response
    exporter.reset()
    await get(app, '/loans/7', { traceparent })
    await Bun.sleep(5)
    const [span] = exporter.getFinishedSpans()
    expect(exporter.getFinishedSpans()).toHaveLength(1)
    expect(span?.name).toBe('GET /loans/:id')
    expect(span?.kind).toBe(SERVER)
    expect(span?.spanContext().traceId).toBe('b'.repeat(32))
    expect(parentOf(span as ReadableSpan)).toBe('c'.repeat(16))
    expect(span?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/loans/:id',
      'http.response.status_code': 200,
    })
    expect(span?.resource.attributes).toMatchObject({
      'service.name': 'library-api',
      'service.version': '1.2.3',
    })
    expect(span?.status.code).toBe(0)
  })

  it('without a traceparent it starts a new trace; a 404 is not an error, a thrown error is', async () => {
    const exporter = new InMemorySpanExporter()
    const app = createApp(quiet)
      .use(opentelemetry({ exporter }))
      .use(
        routes('/x', { public: true })
          .get('/missing', () => {
            throw new NotFoundException('no such book')
          })
          .get('/boom', () => {
            throw new Error('database exploded')
          }),
      )
    await get(app, '/x/missing')
    await Bun.sleep(10) // the warm-up request's span ends just after its response
    exporter.reset()
    await get(app, '/x/missing')
    await get(app, '/x/boom')
    await Bun.sleep(5)
    const [missing, boom] = exporter.getFinishedSpans() as [ReadableSpan, ReadableSpan]
    expect(parentOf(missing)).toBeUndefined()
    expect(missing.status.code).toBe(0)
    expect(boom.status.code).toBe(2) // ERROR
    expect(boom.events.some((e) => e.name === 'exception')).toBe(true)
    expect(boom.attributes['http.response.status_code']).toBe(500)
  })

  it('an outgoing http call is a client span under the request, and the callee gets its traceparent', async () => {
    const seen: (string | null)[] = []
    const target = Bun.serve({
      port: 0,
      fetch: (req) => {
        seen.push(req.headers.get('traceparent'))
        return new Response('ok')
      },
    })
    try {
      const exporter = new InMemorySpanExporter()
      const app = createApp(quiet)
        .use(opentelemetry({ exporter, trustIncomingTrace: true }))
        .use(
          routes('/x', { public: true }).get('/call', async () => {
            await http.get(`http://localhost:${target.port}/books?token=secret`)
            return 'done'
          }),
        )
      await get(app, '/x/call')
      await Bun.sleep(10) // the warm-up request's span ends just after its response
      exporter.reset()
      seen.length = 0
      await get(app, '/x/call', { traceparent })
      await Bun.sleep(5)
      const spans = exporter.getFinishedSpans()
      const server = spans.find((s) => s.kind === SERVER) as ReadableSpan
      const client = spans.find((s) => s.kind === CLIENT) as ReadableSpan
      expect(client.name).toBe('HTTP GET')
      expect(client.spanContext().traceId).toBe('b'.repeat(32))
      expect(parentOf(client)).toBe(server.spanContext().spanId)
      expect(String(client.attributes['url.full'])).not.toContain('secret')
      expect(seen[0]).toBe(`00-${'b'.repeat(32)}-${client.spanContext().spanId}-01`)
    } finally {
      target.stop(true)
    }
  })

  it('a job run is a consumer span with a trace of its own', async () => {
    const exporter = new InMemorySpanExporter()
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
    const bad = job('send-fine', async (_p: { n: number }) => {
      throw new Error('mail is down')
    })
    const app = createApp(quiet)
      .use(queue)
      .use(opentelemetry({ exporter }))
      .use(bad)
      .get('/ping', () => 'pong')
    await get(app, '/ping')
    await Bun.sleep(10) // the warm-up request's span ends just after its response
    exporter.reset()
    await expect(handlers.get('send-fine')?.({ n: 1 })).rejects.toThrow('mail is down')
    const [span] = exporter.getFinishedSpans() as [ReadableSpan]
    expect(span.name).toBe('job send-fine')
    expect(span.kind).toBe(CONSUMER)
    expect(span.status.code).toBe(2)
    expect(parentOf(span)).toBeUndefined()
  })

  it('log lines inside a request carry traceId and spanId', async () => {
    const exporter = new InMemorySpanExporter()
    const lines: string[] = []
    const app = createApp({ logger: { level: 'info' } })
      .use(opentelemetry({ exporter, trustIncomingTrace: true }))
      .use(routes('/x', { public: true }).get('/ok', () => 'ok'))
    await get(app, '/x/ok')
    await Bun.sleep(10) // the warm-up request's span ends just after its response
    exporter.reset()
    const write = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string) => {
      lines.push(String(chunk))
      return true
    }) as typeof process.stdout.write
    try {
      await get(app, '/x/ok', { traceparent })
      await Bun.sleep(5)
    } finally {
      process.stdout.write = write
    }
    const line = lines.map((l) => JSON.parse(l)).find((l) => l.msg === 'request')
    expect(line.traceId).toBe('b'.repeat(32))
    expect(line.spanId).toMatch(/^[0-9a-f]{16}$/)
  })

  it('sampleRate 0 records nothing for a new trace, but follows a caller that sampled', async () => {
    const exporter = new InMemorySpanExporter()
    const app = createApp(quiet)
      .use(opentelemetry({ exporter, sampleRate: 0, trustIncomingTrace: true }))
      .use(routes('/x', { public: true }).get('/ok', () => 'ok'))
    await get(app, '/x/ok')
    await Bun.sleep(10) // the warm-up request's span ends just after its response
    exporter.reset()
    await get(app, '/x/ok')
    expect(exporter.getFinishedSpans()).toHaveLength(0)
    await get(app, '/x/ok', { traceparent })
    await Bun.sleep(5)
    expect(exporter.getFinishedSpans()).toHaveLength(1)
  })

  it('rejects a sampleRate outside 0 to 1', async () => {
    const app = createApp(quiet)
      .use(opentelemetry({ sampleRate: 2 }))
      .get('/ok', () => 'ok')
    expect((await get(app, '/ok')).status).toBe(500)
  })

  it('sends OTLP over HTTP to the collector with the configured headers (the real exporter), and flushes on stop', async () => {
    const received: { path: string; type: string | null; key: string | null; body: Uint8Array }[] =
      []
    const collector = Bun.serve({
      port: 0,
      fetch: async (req) => {
        received.push({
          path: new URL(req.url).pathname,
          type: req.headers.get('content-type'),
          key: req.headers.get('x-api-key'),
          body: new Uint8Array(await req.arrayBuffer()),
        })
        return new Response('{}', { headers: { 'content-type': 'application/json' } })
      },
    })
    const app = createApp(quiet)
      .use(
        opentelemetry({
          serviceName: 'library-api',
          endpoint: `http://localhost:${collector.port}/v1/traces`,
          headers: { 'x-api-key': 'k-123' },
        }),
      )
      .use(routes('/x', { public: true }).get('/ok', () => 'ok'))
      .listen(0)
    try {
      await fetch(`http://localhost:${app.server?.port}/x/ok`)
      await Bun.sleep(20)
      expect(received).toHaveLength(0) // batched: nothing is sent per request
      await app.stop() // shuts the provider down, which sends what is waiting
      await Bun.sleep(300)
    } finally {
      collector.stop(true)
    }
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ path: '/v1/traces', key: 'k-123' })
    expect(received[0]?.type).toContain('json')
    const body = JSON.parse(new TextDecoder().decode(received[0]?.body))
    const resource = body.resourceSpans[0]
    const attr = (name: string) =>
      resource.resource.attributes.find((a: { key: string }) => a.key === name)?.value.stringValue
    expect(attr('service.name')).toBe('library-api')
    expect(resource.scopeSpans[0].spans.map((x: { name: string }) => x.name)).toEqual(['GET /x/ok'])
  })
})

describe('logs: true', () => {
  it('sends each log line as an OpenTelemetry log record linked to its trace, still redacted', async () => {
    const spans = new InMemorySpanExporter()
    const logs = new InMemoryLogRecordExporter()
    const write = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const app = createApp({ logger: { level: 'info', requests: false } })
        .use(opentelemetry({ exporter: spans, logs: { exporter: logs }, trustIncomingTrace: true }))
        .use(
          routes('/loans', { public: true }).get('/:id', ({ params }) => {
            logger.debug('too low to send')
            logger.info('loan opened', { loanId: params.id, password: 'hunter22' })
            logger.error('fine failed', { err: new TypeError('no member') })
            return 'x'
          }),
        )
      await get(app, '/loans/7', { traceparent })
      await Bun.sleep(5)
      // the handler's lines (startup can warn first, in production)
      const all = logs.getFinishedLogRecords()
      expect(all.map((r) => r.body)).not.toContain('too low to send')
      const records = all.filter((r) => r.body === 'loan opened' || r.body === 'fine failed')
      expect(records.map((r) => [r.body, r.severityText, r.severityNumber])).toEqual([
        ['loan opened', 'INFO', 9],
        ['fine failed', 'ERROR', 17],
      ])
      const [opened, failed] = records
      expect(opened?.attributes).toMatchObject({ loanId: '7', password: '[REDACTED]' })
      expect(typeof opened?.attributes.requestId).toBe('string')
      expect(opened?.spanContext?.traceId).toBe('b'.repeat(32))
      expect(opened?.spanContext?.spanId).toBe(spans.getFinishedSpans()[0]?.spanContext().spanId)
      expect(failed?.attributes).toMatchObject({
        'exception.type': 'TypeError',
        'exception.message': 'no member',
      })
      expect(String(failed?.attributes['exception.stacktrace'])).toContain('no member')
      // and the lines are still written to standard output
      // (outside NODE_ENV=test lines are buffered, so one write can hold both)
      const written = write.mock.calls.map((call) => String(call[0])).join('')
      expect(written).toContain('loan opened')
      expect(written).toContain('fine failed')
    } finally {
      write.mockRestore()
    }
  })
})
