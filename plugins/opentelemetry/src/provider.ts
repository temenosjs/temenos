import type { AsyncLocalStorage } from 'node:async_hooks'
import {
  type Context,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  type Tracer,
  trace,
} from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import type { SpanKind as TemenosSpanKind, TraceSpan, TracingProvider } from 'temenos'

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

/** The `Tracing` implementation over one tracer and the app's context storage. */
export function tracingProvider(
  tracer: Tracer,
  storage: AsyncLocalStorage<Context>,
  /** Continue the trace of any caller, not only of the system's own services. */
  trustIncomingTrace = false,
): TracingProvider {
  const current = () => storage.getStore() ?? ROOT_CONTEXT
  return {
    startRequest(name, o) {
      // core gives `headers` only for a call from another service of the system; what anyone else
      // sent is in `unverifiedHeaders`, and is read only when the app said its callers are trusted
      const headers = trustIncomingTrace ? (o.unverifiedHeaders ?? o.headers) : o.headers
      const parent = propagator.extract(ROOT_CONTEXT, headers, readHeaders)
      const span = tracer.startSpan(
        name,
        { kind: KINDS[o.kind ?? 'server'], ...(o.attributes && { attributes: o.attributes }) },
        parent,
      )
      // the rest of this request runs inside the span
      storage.enterWith(trace.setSpan(parent, span))
      return wrap(span)
    },
    async span(name, o, fn) {
      // headers (a message's): continue that trace instead of the current one (ADR-101)
      const parent = o.headers
        ? propagator.extract(ROOT_CONTEXT, o.headers, readHeaders)
        : current()
      const span = tracer.startSpan(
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
  }
}
