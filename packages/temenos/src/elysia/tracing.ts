import type { AnyElysia } from 'elysia'
import { getAppConfig } from '../app/config'
import { getContext } from '../context'
import { type TraceSpan, Tracing } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'
import { SERVICE_TOKEN_HEADER, serviceSecrets, verifyServiceToken } from '../services/token'
import { noteRequestSpan } from '../tracing'
import { hiddenPositions, hideParams } from './logging'
import { nameWork } from './running'

/** The headers given to the provider for a request whose caller is not one of the system's services. */
const NO_HEADERS = new Headers()

/**
 * One server span per request, when a tracing provider is installed: it is named after the route
 * (`GET /loans/:id`) and carries the status. It continues the caller's trace (`traceparent`) when
 * the caller is another service of the system (a valid service token); a request from anyone else
 * starts a trace of its own, so a visitor decides neither the trace id nor whether the request is
 * sampled, and their `tracestate` is not passed on. `url.path` is the path as the request line
 * logs it: the value of a hidden route parameter (`/reset/:token`) is replaced.
 * An answer below 500 is not an error; an unexpected error that became a 5xx is recorded on it (`reportError`).
 * Part of `createApp()`. It starts after the plugins have started, so even the first request is traced.
 */
export function requestTracing<const App extends AnyElysia>(
  app: App,
  registry: Registry,
  /** Whether a route parameter of this name holds something that must not leave the app. */
  isHidden: (name: string) => boolean = () => false,
): App {
  const spans = new WeakMap<Request, TraceSpan>()
  const hidden = new Map<string, number[] | null>()
  let routeCount = -1
  const positionsOf = (route: string): number[] | null => {
    // a route added later can flag a parameter name as hidden: start over when the routes change
    const count = (app as unknown as { routes: unknown[] }).routes.length
    if (count !== routeCount) {
      hidden.clear()
      routeCount = count
    }
    let positions = hidden.get(route)
    if (positions === undefined) {
      positions = hiddenPositions(route, isHidden)
      hidden.set(route, positions)
    }
    return positions
  }
  /** Whether the request comes from another service of the system: its token is checked here too. */
  const fromService = (request: Request): boolean => {
    const token = request.headers.get(SERVICE_TOKEN_HEADER)
    if (token === null) return false
    try {
      const name = getAppConfig(app).service.name
      const secrets = serviceSecrets()
      return (
        !!name && secrets.length > 0 && typeof verifyServiceToken(token, name, secrets) !== 'string'
      )
    } catch {
      return false
    }
  }
  // the parameters are destructured on purpose: Elysia reads them to decide what to prepare, and a
  // bare `ctx` makes it parse the body before the handler (raw-body routes would lose it)
  const start = ({ request, route }: { request: Request; route?: string }) => {
    nameWork(request, route)
    const provider = getProvider(registry, Tracing)
    if (!provider) return
    const path = new URL(request.url).pathname
    const trusted = fromService(request)
    const span = provider.startRequest(`${request.method} ${route ?? path}`, {
      kind: 'server',
      headers: trusted ? request.headers : NO_HEADERS,
      ...(!trusted && { unverifiedHeaders: request.headers }),
      attributes: {
        'http.request.method': request.method,
        ...(route && { 'http.route': route }),
        'url.path': route ? hideParams(path, positionsOf(route)) : path,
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
