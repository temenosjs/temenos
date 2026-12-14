import { AsyncLocalStorage } from 'node:async_hooks'
import {
  type Context,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  SimpleSpanProcessor,
  type SpanExporter,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { definePlugin, type SpanKind as TemenosSpanKind, type TraceSpan, Tracing, t } from 'temenos'

export interface OpenTelemetryOptions {
  /** `service.name` on every span. Default: `OTEL_SERVICE_NAME`, else `temenos-app`. */
  serviceName?: string
  /** `service.version` on every span. */
  serviceVersion?: string
  /**
   * Where traces go (OTLP over HTTP, e.g. `https://collector.example.com:4318/v1/traces`). Default:
   * `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, else `OTEL_EXPORTER_OTLP_ENDPOINT` plus `/v1/traces`,
   * else `http://localhost:4318/v1/traces` with a warning.
   */
  endpoint?: string
  /** Extra headers for the collector (an API key). Default: `OTEL_EXPORTER_OTLP_HEADERS` (`key=value,key=value`). */
  headers?: Record<string, string>
  /** Share of requests to trace, 0 to 1. A request that continues a caller's trace follows the caller's decision. Default 1. */
  sampleRate?: number
  /**
   * Your own span exporter instead of OTLP, for example to print spans or to test. Spans are then
   * exported at once instead of in batches.
   */
  exporter?: SpanExporter
}

const KINDS: Record<TemenosSpanKind, SpanKind> = {
  server: SpanKind.SERVER,
  client: SpanKind.CLIENT,
  internal: SpanKind.INTERNAL,
  consumer: SpanKind.CONSUMER,
}

const propagator = new W3CTraceContextPropagator()
const readHeaders = {
  get: (carrier: Headers, key: string) => carrier.get(key) ?? undefined,
  keys: (carrier: Headers) => [...carrier.keys()],
}
const writeHeaders = {
  set: (carrier: Headers, key: string, value: string) => carrier.set(key, value),
}

/** `key=value,key=value`, values percent-encoded (the OpenTelemetry convention). */
function parseHeaders(text: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const pair of (text ?? '').split(',')) {
    const at = pair.indexOf('=')
    if (at < 1) continue
    headers[pair.slice(0, at).trim()] = decodeURIComponent(pair.slice(at + 1).trim())
  }
  return headers
}

const wrap = (span: Span): TraceSpan => ({
  setAttribute: (key, value) => void span.setAttribute(key, value),
  recordError(error) {
    span.recordException(error instanceof Error ? error : String(error))
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: error instanceof Error ? error.message : String(error),
    })
  },
  rename: (name) => void span.updateName(name),
  end(options) {
    if (options?.failed) span.setStatus({ code: SpanStatusCode.ERROR })
    span.end()
  },
})

const providers = new WeakMap<object, TracerProvider>()

/**
 * Traces the app with OpenTelemetry and sends the spans to a collector over OTLP/HTTP (Jaeger,
 * Grafana Tempo, Honeycomb, Datadog's agent and any other OTLP endpoint).
 *
 * What is traced, with nothing to write in your code: every request (a server span named after the
 * route, continuing the caller's trace from `traceparent`), every outgoing `http` call (a client
 * span, with `traceparent` sent on so the next service joins the trace), every `transaction()`
 * and every job run. Log lines inside a trace carry `traceId` and `spanId`. A job starts a trace of
 * its own: the trace is not carried through the queue.
 *
 * It does not register a global OpenTelemetry SDK, so it does not collide with one your app
 * already runs.
 *
 * @example
 * // src/app.ts
 * import { opentelemetry } from '@temenosjs/opentelemetry'
 *
 * export const app = createApp()
 *   .use(opentelemetry({ serviceName: 'library-api' })) // OTEL_EXPORTER_OTLP_ENDPOINT says where
 *   .use(loanModule)
 */
export function opentelemetry(options: OpenTelemetryOptions = {}) {
  const storage = new AsyncLocalStorage<Context>()
  const current = () => storage.getStore() ?? ROOT_CONTEXT
  let tracer: ReturnType<TracerProvider['getTracer']> | undefined

  return definePlugin({
    name: 'opentelemetry',
    temenos: '^0',
    provides: Tracing,
    env: {
      OTEL_SERVICE_NAME: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_ENDPOINT: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_HEADERS: t.Optional(t.String({ minLength: 1, secret: true })),
    },
    setup: ({ provide, env, app, logger }) => {
      const rate = options.sampleRate ?? 1
      if (!(rate >= 0 && rate <= 1)) {
        throw new Error('opentelemetry(): sampleRate is a number from 0 to 1.')
      }
      let exporter = options.exporter
      if (!exporter) {
        const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/$/, '')
        const url =
          options.endpoint ??
          env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
          (base ? `${base}/v1/traces` : undefined)
        if (!url) {
          logger.warn(
            'opentelemetry: no endpoint (OTEL_EXPORTER_OTLP_ENDPOINT); sending traces to http://localhost:4318/v1/traces',
          )
        }
        exporter = new OTLPTraceExporter({
          url: url ?? 'http://localhost:4318/v1/traces',
          headers: { ...parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS), ...options.headers },
        })
      }
      const provider = new TracerProvider({
        resource: resourceFromAttributes({
          'service.name': options.serviceName ?? env.OTEL_SERVICE_NAME ?? 'temenos-app',
          ...(options.serviceVersion && { 'service.version': options.serviceVersion }),
        }),
        sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(rate) }),
        spanProcessors: [
          options.exporter
            ? new SimpleSpanProcessor({ exporter })
            : new BatchSpanProcessor({ exporter }),
        ],
      })
      providers.set(app, provider)
      tracer = provider.getTracer('@temenosjs/opentelemetry')
      const tr = tracer

      provide(Tracing, {
        startRequest(name, o) {
          const parent = propagator.extract(ROOT_CONTEXT, o.headers, readHeaders)
          const span = tr.startSpan(
            name,
            { kind: KINDS[o.kind ?? 'server'], ...(o.attributes && { attributes: o.attributes }) },
            parent,
          )
          // the rest of this request runs inside the span
          storage.enterWith(trace.setSpan(parent, span))
          return wrap(span)
        },
        async span(name, o, fn) {
          const parent = current()
          const span = tr.startSpan(
            name,
            {
              kind: KINDS[o.kind ?? 'internal'],
              ...(o.attributes && { attributes: o.attributes }),
            },
            parent,
          )
          const handle = wrap(span)
          try {
            return await storage.run(trace.setSpan(parent, span), () => fn(handle))
          } catch (error) {
            handle.recordError(error)
            throw error
          } finally {
            handle.end()
          }
        },
        inject(headers) {
          propagator.inject(current(), headers, writeHeaders)
        },
        active() {
          const context = trace.getSpan(current())?.spanContext()
          return context && trace.isSpanContextValid(context)
            ? { traceId: context.traceId, spanId: context.spanId }
            : undefined
        },
      })
    },
    // spans still waiting in the batch are sent before the app exits
    onStop: async ({ app }) => {
      await providers.get(app)?.shutdown()
    },
  })()
}
