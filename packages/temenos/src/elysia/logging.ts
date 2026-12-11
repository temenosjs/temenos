import type { AnyElysia } from 'elysia'
import { getContext } from '../context'
import { bindLogger } from '../logger'
import type { Logger } from '../logger/logger'
import { didTimeOut, onRequestTimeout } from './timeout'

/** The path of a request url, without parsing it (`new URL` is slow on the hot path). */
function pathOf(url: string): string {
  const start = url.indexOf('/', url.indexOf('//') + 2)
  if (start === -1) return '/'
  let end = url.length
  for (const mark of ['?', '#']) {
    const at = url.indexOf(mark, start)
    if (at !== -1 && at < end) end = at
  }
  return url.slice(start, end)
}

/**
 * The path with the value of every hidden route parameter replaced: `/reset/abc123` on the route
 * `/reset/:token` is logged as `/reset/[REDACTED]`. The route pattern is logged next to it anyway.
 */
function hideParams(
  path: string,
  route: string | undefined,
  params: Record<string, string> | undefined,
  isHidden: (name: string) => boolean,
): string {
  if (!route || !params || !route.includes(':')) return path
  const pattern = route.split('/')
  const parts = path.split('/')
  pattern.forEach((part, i) => {
    if (
      part.startsWith(':') &&
      isHidden(part.slice(1).replace(/\?$/, '')) &&
      parts[i] !== undefined
    )
      parts[i] = '[REDACTED]'
  })
  return parts.join('/')
}

/**
 * Binds the app's logger to each request (so `logger` in services uses the app's settings) and
 * writes one line per response: method, path, route, status, duration. Part of `createApp()`.
 * The query string is not logged (it can hold tokens).
 */
export function requestLogging<const App extends AnyElysia>(
  app: App,
  logger: Logger,
  /** Whether a route parameter of this name holds something that must not be logged (`/reset/:token`). */
  isHidden: (name: string) => boolean = () => false,
): App {
  const starts = new WeakMap<Request, number>()
  return app
    .onRequest(({ request }) => {
      const context = getContext()
      if (context) bindLogger(context, logger)
      const started = performance.now()
      starts.set(request, started)
      const requestId = context?.requestId
      // the timer has no request context, so it logs with the id captured here
      onRequestTimeout(request, () =>
        logger.child(requestId ? { requestId } : {}).warn('request', {
          method: request.method,
          path: pathOf(request.url),
          status: 408,
          durationMs: Math.round((performance.now() - started) * 100) / 100,
        }),
      )
    })
    .onAfterResponse({ as: 'global' }, (ctx) => {
      const { request, route, set, params } = ctx as unknown as {
        request: Request
        route?: string
        set: { status?: number | string }
        params?: Record<string, string>
      }
      if (didTimeOut(request)) return // already logged as 408 when it was cut short
      const status = Number(set.status ?? 200)
      const started = starts.get(request)
      logger[status >= 500 ? 'error' : 'info']('request', {
        method: request.method,
        path: hideParams(pathOf(request.url), route, params, isHidden),
        ...(route && { route }),
        status,
        ...(started !== undefined && {
          durationMs: Math.round((performance.now() - started) * 100) / 100,
        }),
      })
    }) as unknown as App
}
