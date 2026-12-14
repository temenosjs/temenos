// M0 spike: OpenTelemetry trace context through HTTP and broker message headers, on Bun.
// Uses the same mechanics as @temenosjs/opentelemetry: a private AsyncLocalStorage<Context>,
// the W3C propagator, startRequest() = extract + enterWith, span() = storage.run.
// Run: bun src/trace.ts   (needs NATS: docker run -d -p 4222:4222 nats:2 -js)
import { AsyncLocalStorage } from 'node:async_hooks'
import { AckPolicy, jetstream, jetstreamManager } from '@nats-io/jetstream'
import { type MsgHdrs, headers as natsHeaders } from '@nats-io/nats-core'
import { connect } from '@nats-io/transport-node'
import {
  type Context,
  propagation,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  trace,
} from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

let failed = 0
const check = (name: string, pass: boolean, detail: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`)
}

/** One "service": its own provider, storage and helpers, like one app with the plugin. */
function service(name: string, exporter: InMemorySpanExporter) {
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  const tracer = provider.getTracer(name)
  const storage = new AsyncLocalStorage<Context>()
  const propagator = new W3CTraceContextPropagator()
  const current = () => storage.getStore() ?? ROOT_CONTEXT
  return {
    name,
    storage,
    current,
    /** what the plugin's startRequest does (enterWith) */
    startRequest(spanName: string, kind: SpanKind, carrier: Record<string, string>): Span {
      const parent = propagator.extract(ROOT_CONTEXT, carrier, {
        get: (c, k) => c[k],
        keys: (c) => Object.keys(c),
      })
      const span = tracer.startSpan(
        spanName,
        { kind, attributes: { 'service.name': name } },
        parent,
      )
      storage.enterWith(trace.setSpan(parent, span))
      return span
    },
    /** what the plugin's span() does (run) */
    async span<T>(spanName: string, kind: SpanKind, fn: () => Promise<T>): Promise<T> {
      const parent = current()
      const span = tracer.startSpan(
        spanName,
        { kind, attributes: { 'service.name': name } },
        parent,
      )
      try {
        return await storage.run(trace.setSpan(parent, span), fn)
      } finally {
        span.end()
      }
    },
    inject(): Record<string, string> {
      const carrier: Record<string, string> = {}
      propagator.inject(current(), carrier, {
        set: (c, k, v) => {
          c[k] = v
        },
      })
      return carrier
    },
    traceId: () => trace.getSpan(current())?.spanContext().traceId,
  }
}
void propagation

const exporter = new InMemorySpanExporter()

// 1. AsyncLocalStorage keeps the context across the async boundaries a handler uses on Bun.
{
  const s = service('probe', exporter)
  const results: Record<string, boolean> = {}
  await s.span('root', SpanKind.INTERNAL, async () => {
    const id = s.traceId()
    await Bun.sleep(1)
    results.afterAwait = s.traceId() === id
    await new Promise<void>((r) =>
      setTimeout(() => {
        results.setTimeout = s.traceId() === id
        r()
      }, 1),
    )
    await new Promise<void>((r) =>
      queueMicrotask(() => {
        results.microtask = s.traceId() === id
        r()
      }),
    )
    const all = await Promise.all(
      [1, 2, 3].map(async () => {
        await Bun.sleep(1)
        return s.traceId() === id
      }),
    )
    results.promiseAll = all.every(Boolean)
    const server = Bun.serve({ port: 0, fetch: () => new Response('ok') })
    await fetch(`http://localhost:${server.port}`)
    results.afterFetch = s.traceId() === id
    server.stop(true)
    await new Promise<void>((r) =>
      setImmediate(() => {
        results.setImmediate = s.traceId() === id
        r()
      }),
    )
    const ee = new (await import('node:events')).EventEmitter()
    const p = new Promise<void>((r) =>
      ee.once('x', () => {
        results.eventEmitter = s.traceId() === id
        r()
      }),
    )
    ee.emit('x')
    await p
  })
  check(
    'ALS on Bun: context survives await, timers, microtasks, Promise.all, fetch, setImmediate, emitters',
    Object.values(results).every(Boolean),
    results,
  )
}

// 2. Consumer loop: startRequest() uses enterWith. Does one message's trace leak into the next
//    message, or into the loop after it?
{
  const s = service('loop', exporter)
  const msgs = [
    '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1111111111111111-01',
    '00-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-2222222222222222-01',
    '',
  ]
  // a) enterWith directly in the loop body
  const seenA: (string | undefined)[] = []
  for (const tp of msgs) {
    const before = s.traceId()
    if (tp) {
      const span = s.startRequest('msg', SpanKind.CONSUMER, { traceparent: tp })
      await Bun.sleep(1)
      span.end()
    }
    seenA.push(before)
  }
  const leakA = seenA.some((x) => x !== undefined) || s.traceId() !== undefined
  console.log(
    `INFO  enterWith directly in a for-loop body: leaks into later iterations = ${leakA} (${JSON.stringify(seenA)})`,
  )
  // b) each message handled in its own async function call, started from a clean context
  const s2 = service('loop2', exporter)
  const seenB: (string | undefined)[] = []
  const handle = async (tp: string) => {
    seenB.push(s2.traceId())
    if (!tp) return
    const span = s2.startRequest('msg', SpanKind.CONSUMER, { traceparent: tp })
    await Bun.sleep(1)
    span.end()
  }
  for (const tp of msgs) await s2.storage.run(ROOT_CONTEXT, () => handle(tp))
  check(
    'enterWith inside storage.run(ROOT, handler) per message: no leak',
    seenB.every((x) => x === undefined) && s2.traceId() === undefined,
    { seenB, after: s2.traceId() },
  )
  // c) same, but a plain async call without the run() wrapper
  const s3 = service('loop3', exporter)
  const seenC: (string | undefined)[] = []
  const handle3 = async (tp: string) => {
    seenC.push(s3.traceId())
    if (!tp) return
    const span = s3.startRequest('msg', SpanKind.CONSUMER, { traceparent: tp })
    await Bun.sleep(1)
    span.end()
  }
  for (const tp of msgs) await handle3(tp)
  console.log(
    `INFO  enterWith inside a plain async call per message: leak = ${seenC.some((x) => x !== undefined) || s3.traceId() !== undefined} (${JSON.stringify(seenC)}, after ${s3.traceId()})`,
  )
}

// 3. One trace across HTTP and the broker:
//    client -> loans (HTTP server) -> emit (producer, context saved in the outbox row)
//    -> relay (no context) -> NATS headers -> notifications (consumer) -> members (HTTP)
{
  exporter.reset()
  const loans = service('loans', exporter)
  const notifications = service('notifications', exporter)
  const members = service('members', exporter)
  const nc = await connect({ servers: process.env.NATS_URL ?? 'localhost:4222' })
  const jsm = await jetstreamManager(nc)
  await jsm.streams.delete('TRACE').catch(() => {})
  await jsm.streams.add({ name: 'TRACE', subjects: ['trace.>'] })
  await jsm.consumers.add('TRACE', {
    durable_name: 'notifications',
    ack_policy: AckPolicy.Explicit,
  })
  const js = jetstream(nc)

  const membersServer = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const span = members.startRequest(
        'GET /members/:id',
        SpanKind.SERVER,
        Object.fromEntries(req.headers),
      )
      span.end()
      return Response.json({ email: 'reader@example.com' })
    },
  })
  const outbox: { payload: string; headers: Record<string, string> }[] = []
  const loansServer = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const span = loans.startRequest(
        'POST /loans',
        SpanKind.SERVER,
        Object.fromEntries(req.headers),
      )
      // emit(LoanCreated) inside the transaction: a producer span, its context stored with the row
      await loans.span('publish loans.loan-created', SpanKind.PRODUCER, async () => {
        outbox.push({ payload: JSON.stringify({ loanId: 'l-1' }), headers: loans.inject() })
      })
      span.end()
      return Response.json({ loanId: 'l-1' }, { status: 201 })
    },
  })
  // relay: runs later, outside any request context, copies the saved headers onto the message
  const relay = async () => {
    for (const row of outbox.splice(0)) {
      const h: MsgHdrs = natsHeaders()
      for (const [k, v] of Object.entries(row.headers)) h.set(k, v)
      await js.publish('trace.loans.loan-created', row.payload, { headers: h })
    }
  }
  // consumer: one clean context per message, consumer span continues the trace from headers
  const consumer = await js.consumers.get('TRACE', 'notifications')
  const msgs = await consumer.consume({ max_messages: 10 })
  const done = (async () => {
    for await (const m of msgs) {
      await notifications.storage.run(ROOT_CONTEXT, async () => {
        const carrier: Record<string, string> = {}
        for (const k of m.headers?.keys() ?? []) carrier[k] = m.headers?.get(k) ?? ''
        const span = notifications.startRequest(
          'process loans.loan-created',
          SpanKind.CONSUMER,
          carrier,
        )
        await notifications.span('GET members', SpanKind.CLIENT, async () => {
          await fetch(`http://localhost:${membersServer.port}/members/m-1`, {
            headers: notifications.inject(),
          })
        })
        span.end()
        m.ack()
      })
      break
    }
  })()

  const clientTrace = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'
  await fetch(`http://localhost:${loansServer.port}/loans`, {
    method: 'POST',
    headers: { traceparent: clientTrace },
  })
  await relay()
  await done
  await Bun.sleep(50)
  const spans = exporter.getFinishedSpans()
  const by = (n: string) => spans.find((s) => s.name === n)
  const chain = [
    'POST /loans',
    'publish loans.loan-created',
    'process loans.loan-created',
    'GET members',
    'GET /members/:id',
  ]
  const parentOk = chain
    .slice(1)
    .every((n, i) => by(n)?.parentSpanContext?.spanId === by(chain[i] ?? '')?.spanContext().spanId)
  const traceIds = new Set(spans.map((s) => s.spanContext().traceId))
  check(
    'one trace: HTTP -> producer -> NATS headers -> consumer -> HTTP',
    traceIds.size === 1 &&
      traceIds.has('0af7651916cd43dd8448eb211c80319c') &&
      parentOk &&
      spans.length === 5,
    {
      spans: spans.map((s) => `${s.name} (${SpanKind[s.kind]})`),
      traceIds: [...traceIds],
      parentChainOk: parentOk,
      rootParent: by('POST /loans')?.parentSpanContext?.spanId,
    },
  )
  loansServer.stop(true)
  membersServer.stop(true)
  await nc.drain()
}

console.log(`${failed} failed`)
process.exit(failed ? 1 : 0)
