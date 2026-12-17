import type { AnyElysia } from 'elysia'
import type { AppConfig } from '../app/config'
import { PayloadTooLargeException } from '../errors'
import { formatBytes } from '../size'

type RouteInfo = { method: string; path: string; hooks?: { detail?: Record<string, unknown> } }

/** The declared length of a request body, or `undefined` when there is none or it is not a number. */
function declaredLength(request: Request): number | undefined {
  const raw = request.headers.get('content-length')
  if (raw === null || !/^\d+$/.test(raw)) return undefined
  return Number(raw)
}

/**
 * Body size limit of `createApp()` (ADR-044): 413 `PAYLOAD_TOO_LARGE` when a request declares more
 * than the app's `bodyLimit` (default 1 MB) or its route's own `bodyLimit`.
 *
 * Two checks from the same `Content-Length`. Before routing, the request is refused if it is over
 * the largest limit anywhere in the app, so nothing is read for a hopeless body. After routing, the
 * route's own limit is applied exactly. A body with no declared length (chunked) is not counted
 * here; the server's own cap (`maxRequestBodySize`, set to twice the largest limit when listening) stops it.
 */
export function bodyLimits<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const appLimit = config.bodyLimit
  const perRoute = new Map<string, number>()
  let ceiling: number | undefined

  const own = (method: string, route: string): number => {
    const key = `${method} ${route}`
    const known = perRoute.get(key)
    if (known !== undefined) return known
    const found = (app as unknown as { routes: RouteInfo[] }).routes.find(
      (r) => (r.method === method || r.method === 'ALL') && r.path === route,
    )
    const limit = (found?.hooks?.detail?.['x-body-limit'] as number | undefined) ?? appLimit
    perRoute.set(key, limit)
    return limit
  }

  const compute = (): number => {
    let max = appLimit
    for (const r of (app as unknown as { routes: RouteInfo[] }).routes) {
      const limit = r.hooks?.detail?.['x-body-limit']
      if (typeof limit === 'number' && limit > max) max = limit
    }
    return max
  }
  /** The largest limit in the app, found once routes are final (the first request). */
  const largest = (): number => {
    ceiling ??= compute()
    return ceiling
  }

  // A body sent in chunks declares no length, so the checks below cannot see it. The server itself
  // refuses anything far past the largest limit, whatever the encoding. It is read when the app starts
  // listening, after every module is mounted, so it already knows each route's own limit.
  const elysia = app as unknown as { config: { serve?: Record<string, unknown> } }
  elysia.config.serve ??= {}
  const serve = elysia.config.serve
  if (serve.maxRequestBodySize === undefined) {
    Object.defineProperty(serve, 'maxRequestBodySize', {
      enumerable: true,
      configurable: true,
      // twice the largest limit: a request that declares a length over a limit still reaches the check
      // above and gets the standard 413 body; the server only stops what is far past it, or undeclared
      get: () => compute() * 2,
    })
  }

  const tooLarge = (limit: number) =>
    new PayloadTooLargeException(
      `The request body is too large (the limit is ${formatBytes(limit)})`,
      {
        details: { limit },
      },
    )

  return app
    .onRequest(({ request }) => {
      const length = declaredLength(request)
      if (length !== undefined && length > largest()) throw tooLarge(largest())
    })
    .onTransform({ as: 'global' }, (ctx) => {
      const { request, route } = ctx as unknown as { request: Request; route: string }
      const length = declaredLength(request)
      if (length === undefined) return
      const limit = own(request.method, route)
      if (length > limit) throw tooLarge(limit)
    }) as unknown as App
}
