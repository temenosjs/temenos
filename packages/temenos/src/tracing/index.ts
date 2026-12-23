import { getContext, type RequestContext } from '../context'
import { sanitizeThrown } from '../logger/redact'
import {
  type SpanOptions,
  type TraceSpan,
  Tracing,
  type TracingProvider,
} from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry } from '../plugins/registry'

const nothing: TraceSpan = {
  setAttribute() {},
  recordError() {},
  rename() {},
  end() {},
}

/**
 * Runs `fn` in a span of the app's tracing provider, or just runs it when there is none (nothing
 * to pay). The app is the current request's or job's unless `registry` says which.
 */
export function traced<T>(
  name: string,
  options: SpanOptions,
  fn: (span: TraceSpan) => T | Promise<T>,
  registry: Registry | undefined = currentRegistry(),
): Promise<T> {
  const provider = getProvider(registry, Tracing)
  if (!provider) return Promise.resolve(fn(nothing))
  return spanWithSafeErrors(provider, name, options, fn)
}

/**
 * What leaves the app on a span is the same cleaned error the logger and the error tracker get:
 * no secret values, no database row values, no values a query ran with. The provider never sees
 * the original: a throw of `fn` is recorded here and rethrown once the span has ended.
 */
async function spanWithSafeErrors<T>(
  provider: TracingProvider,
  name: string,
  options: SpanOptions,
  fn: (span: TraceSpan) => T | Promise<T>,
): Promise<T> {
  let failure: { error: unknown } | undefined
  const result = await provider.span(name, options, async (span) => {
    try {
      return await fn(safeSpan(span))
    } catch (error) {
      failure = { error }
      span.recordError(sanitizeThrown(error))
      return undefined as T
    }
  })
  if (failure) throw failure.error
  return result
}

/** The span as core and its callers use it: an error recorded on it is cleaned first. */
function safeSpan(span: TraceSpan): TraceSpan {
  return {
    setAttribute: (key, value) => span.setAttribute(key, value),
    recordError: (error) => span.recordError(sanitizeThrown(error)),
    rename: (name) => span.rename(name),
    end: (options) => span.end(options),
  }
}

/** Puts the current trace in the headers of a call to another service (`traceparent`). */
export function injectTrace(headers: Headers): void {
  if (!getContext()) return
  getProvider(currentRegistry(), Tracing)?.inject(headers)
}

/** The ids of the current span, or `undefined` when nothing is traced. */
export function activeTrace(): { traceId: string; spanId: string } | undefined {
  if (!getContext()) return undefined
  return getProvider(currentRegistry(), Tracing)?.active()
}

const requestSpans = new WeakMap<RequestContext, TraceSpan>()

/** Remembers the span of a request, so an unexpected error can be recorded on it. */
export function noteRequestSpan(context: RequestContext, span: TraceSpan): void {
  requestSpans.set(context, span)
}

/** Records an unexpected error (one that became a 5xx) on the current request's span. */
export function recordRequestError(error: unknown | (() => unknown)): void {
  const context = getContext()
  const span = context && requestSpans.get(context)
  if (span) span.recordError(sanitizeThrown(typeof error === 'function' ? error() : error))
}
