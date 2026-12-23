import { getContext, type RequestContext } from '../context'
import { type SpanOptions, type TraceSpan, Tracing } from '../plugins/contracts'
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
  return provider.span(name, options, fn)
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
  if (span) span.recordError(typeof error === 'function' ? error() : error)
}
