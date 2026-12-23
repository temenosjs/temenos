import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@opentelemetry/api'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  type LogRecordExporter,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs'
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  SimpleSpanProcessor,
  type SpanExporter,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { definePlugin, Tracing, t } from 'temenos'
import { logSink } from './logs'
import { tracingProvider } from './provider'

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
  /**
   * Share of requests to trace, 0 to 1. A request that continues the trace of another service of
   * the system follows that service's decision. Default 1.
   */
  sampleRate?: number
  /**
   * Continue the trace of any caller that sends `traceparent`, not only of the system's own
   * services (calls with a service token). Turn it on only when everything that can reach the app
   * is yours (a gateway or a mesh that starts the traces): a caller then chooses the trace id and
   * whether the request is sampled, and its `tracestate` is passed on. Default `false`: a request
   * from outside starts a new trace.
   */
  trustIncomingTrace?: boolean
  /**
   * Your own span exporter instead of OTLP, for example to print spans or to test. Spans are then
   * exported at once instead of in batches.
   */
  exporter?: SpanExporter
  /**
   * Also send the app's log lines to the collector as OpenTelemetry logs, each linked to its trace
   * and span. The lines are still written to standard output, at the app's log level and already
   * redacted. `true` sends them over OTLP/HTTP to `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, else
   * `OTEL_EXPORTER_OTLP_ENDPOINT` plus `/v1/logs`; `{ endpoint }` names it; `{ exporter }` is your
   * own log record exporter (exported at once). Default: off.
   */
  logs?: boolean | { endpoint?: string; exporter?: LogRecordExporter }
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

const providers = new WeakMap<object, TracerProvider>()
const logProviders = new WeakMap<object, LoggerProvider>()

/**
 * Traces the app with OpenTelemetry and sends the spans to a collector over OTLP/HTTP (Jaeger,
 * Grafana Tempo, Honeycomb, Datadog's agent and any other OTLP endpoint).
 *
 * What is traced, with nothing to write in your code: every request (a server span named after the
 * route, continuing the trace of a calling service of the system), every outgoing `http` call (a client
 * span, with `traceparent` sent on so the next service joins the trace), every `transaction()`
 * and every job run. Log lines inside a trace carry `traceId` and `spanId`. A job starts a trace of
 * its own: the trace is not carried through the queue. With `logs: true` the log lines are sent to
 * the collector too, each linked to its trace.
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

  return definePlugin({
    name: 'opentelemetry',
    temenos: '^1',
    provides: Tracing,
    env: {
      OTEL_SERVICE_NAME: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_ENDPOINT: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: t.Optional(t.String({ minLength: 1 })),
      OTEL_EXPORTER_OTLP_HEADERS: t.Optional(t.String({ minLength: 1, secret: true })),
    },
    setup: ({ provide, env, app, logger, onLog }) => {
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
      const resource = resourceFromAttributes({
        'service.name': options.serviceName ?? env.OTEL_SERVICE_NAME ?? 'temenos-app',
        ...(options.serviceVersion && { 'service.version': options.serviceVersion }),
      })
      const provider = new TracerProvider({
        resource,
        sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(rate) }),
        spanProcessors: [
          options.exporter
            ? new SimpleSpanProcessor({ exporter })
            : new BatchSpanProcessor({ exporter }),
        ],
      })
      providers.set(app, provider)
      if (options.logs) {
        const own = options.logs === true ? {} : options.logs
        const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/$/, '')
        const logExporter =
          own.exporter ??
          new OTLPLogExporter({
            url:
              own.endpoint ??
              env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT ??
              (base ? `${base}/v1/logs` : 'http://localhost:4318/v1/logs'),
            headers: { ...parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS), ...options.headers },
          })
        const logProvider = new LoggerProvider({
          resource,
          processors: [
            own.exporter
              ? new SimpleLogRecordProcessor({ exporter: logExporter })
              : new BatchLogRecordProcessor({ exporter: logExporter }),
          ],
        })
        logProviders.set(app, logProvider)
        onLog(logSink(logProvider.getLogger('@temenosjs/opentelemetry')))
      }
      provide(
        Tracing,
        tracingProvider(
          provider.getTracer('@temenosjs/opentelemetry'),
          storage,
          options.trustIncomingTrace === true,
        ),
      )
    },
    // spans still waiting in the batch are sent before the app exits
    onStop: async ({ app }) => {
      await Promise.all([providers.get(app)?.shutdown(), logProviders.get(app)?.shutdown()])
    },
  })()
}
