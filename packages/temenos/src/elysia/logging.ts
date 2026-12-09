import type { AnyElysia } from 'elysia'
import { getContext } from '../context'
import { bindLogger } from '../logger'
import type { Logger } from '../logger/logger'
import { didTimeOut, onRequestTimeout } from './timeout'

/**
 * Binds the app's logger to each request (so `logger` in services uses the app's settings) and
 * writes one line per response: method, path, route, status, duration. Part of `createApp()`.
 * The query string is not logged (it can hold tokens).
 */
export function requestLogging<const App extends AnyElysia>(app: App, logger: Logger): App {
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
          path: new URL(request.url).pathname,
          status: 408,
          durationMs: Math.round((performance.now() - started) * 100) / 100,
        }),
      )
    })
    .onAfterResponse({ as: 'global' }, (ctx) => {
      const { request, route, set } = ctx as unknown as {
        request: Request
        route?: string
        set: { status?: number | string }
      }
      if (didTimeOut(request)) return // already logged as 408 when it was cut short
      const status = Number(set.status ?? 200)
      const started = starts.get(request)
      logger[status >= 500 ? 'error' : 'info']('request', {
        method: request.method,
        path: new URL(request.url).pathname,
        ...(route && { route }),
        status,
        ...(started !== undefined && {
          durationMs: Math.round((performance.now() - started) * 100) / 100,
        }),
      })
    }) as unknown as App
}
