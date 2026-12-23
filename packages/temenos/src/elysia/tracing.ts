import type { AnyElysia } from 'elysia'
import { getContext } from '../context'
import { type TraceSpan, Tracing } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'
import { noteRequestSpan } from '../tracing'
import { nameWork } from './running'

/**
 * One server span per request, when a tracing provider is installed: it continues the caller's
 * trace (`traceparent`), is named after the route (`GET /loans/:id`), and carries the status. An
 * answer below 500 is not an error; an unexpected error that became a 5xx is recorded on it (`reportError`).
 * Part of `createApp()`. It starts after the plugins have started, so even the first request is traced.
 */
export function requestTracing<const App extends AnyElysia>(app: App, registry: Registry): App {
  const spans = new WeakMap<Request, TraceSpan>()
  // the parameters are destructured on purpose: Elysia reads them to decide what to prepare, and a
  // bare `ctx` makes it parse the body before the handler (raw-body routes would lose it)
  const start = ({ request, route }: { request: Request; route?: string }) => {
    nameWork(request, route)
    const provider = getProvider(registry, Tracing)
    if (!provider) return
    const path = new URL(request.url).pathname
    const span = provider.startRequest(`${request.method} ${route ?? path}`, {
      kind: 'server',
      headers: request.headers,
      attributes: {
        'http.request.method': request.method,
        ...(route && { 'http.route': route }),
        'url.path': path,
      },
    })
    spans.set(request, span)
    const context = getContext()
    if (context) noteRequestSpan(context, span)
  }
  const finish = ({ request, set }: { request: Request; set: { status?: number | string } }) => {
    const span = spans.get(request)
    if (!span) return
    spans.delete(request)
    const status = Number(set.status ?? 200)
    span.setAttribute('http.response.status_code', status)
    span.end({ failed: status >= 500 })
  }
  return app
    .onTransform({ as: 'global' }, start as never)
    .onAfterResponse({ as: 'global' }, finish as never) as unknown as App
}
