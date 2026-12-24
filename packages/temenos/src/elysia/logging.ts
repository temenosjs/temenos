import type { AnyElysia } from 'elysia'
import { workEnded, workStarted } from '../app/event-loop'
import { getContext, type RequestContext } from '../context'
import { queriesOf, reportRepeatedQueries } from '../database/queries'
import { bindLogger } from '../logger'
import type { Logger } from '../logger/logger'
import type { Registry } from '../plugins/registry'
import { responseStatus } from './response-status'
import { forgetWork, noteWork } from './running'
import { isStartRequest } from './start-request'
import { markSync } from './sync-hook'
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
 * Positions of the hidden parameters of a route (`/reset/:token` → `[2]`), or `null` when it has none.
 * Worked out once per route: most routes have none and log the path as it is.
 */
export function hiddenPositions(
  route: string,
  isHidden: (name: string) => boolean,
): number[] | null {
  if (!route.includes(':')) return null
  const positions: number[] = []
  route.split('/').forEach((part, i) => {
    if (part.startsWith(':') && isHidden(part.slice(1).replace(/\?$/, ''))) positions.push(i)
  })
  return positions.length ? positions : null
}

/**
 * The path with the value of every hidden route parameter replaced: `/reset/abc123` on the route
 * `/reset/:token` is logged as `/reset/[REDACTED]`. The route pattern is logged next to it anyway.
 */
export function hideParams(path: string, positions: number[] | null): string {
  if (!positions) return path
  const parts = path.split('/')
  for (const i of positions) if (parts[i] !== undefined) parts[i] = '[REDACTED]'
  return parts.join('/')
}

/** What a slow request spent in the database, for its log line. */
function queriesTaken(context: RequestContext | undefined) {
  const ran = queriesOf(context)
  return ran && { queries: ran.count, queriesMs: ran.ms }
}

/**
 * Binds the app's logger to each request (so `logger` in services uses the app's settings) and
 * writes one line per response: method, path, route, status, duration. Part of `createApp()`.
 * Successful probe and scrape calls (`quiet` routes) are written at `debug`.
 * The query string is not logged (it can hold tokens).
 */
export function requestLogging<const App extends AnyElysia>(
  app: App,
  logger: Logger,
  /** Whether a route parameter of this name holds something that must not be logged (`/reset/:token`). */
  isHidden: (name: string) => boolean = () => false,
  /**
   * Routes a platform calls every few seconds (`/health`, `/ready`, `/metrics`): an answer under
   * 400 is logged at `debug`, so probes do not fill the log. Failures are logged as usual.
   */
  quiet: ReadonlySet<string> = new Set(),
  /**
   * `null`: no request lines (the logger is still bound). `sampleRate` keeps that share of
   * the lines of successful requests; `slowMs` writes slower ones at `warn` and always.
   */
  lines: Readonly<{ sampleRate: number; slowMs: number | undefined }> | null,
  registry: Registry,
): App {
  const starts = new WeakMap<Request, number>()
  const hidden = new Map<string, number[] | null>()
  let routeCount = -1
  const positionsOf = (route: string | undefined, params: unknown): number[] | null => {
    if (!route || !params) return null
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
  // Always synchronous, but Elysia reads the timeout callback's `=> logger.child(` as async and
  // would make every request's outer handler async for it.
  const onRequest = ({ request }: { request: Request }) => {
    const context = getContext()
    if (context) bindLogger(context, logger)
    const started = performance.now()
    starts.set(request, started)
    noteWork(request, workStarted(registry, request.method))
    const requestId = context?.requestId
    // the timer has no request context, so it logs with the id captured here
    onRequestTimeout(request, () => {
      if (!lines) return
      logger.child(requestId ? { requestId } : {}).warn('request', {
        method: request.method,
        path: pathOf(request.url),
        status: 408,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      })
    })
  }
  app.onRequest(onRequest as never)
  markSync(app, 'request', onRequest)
  return app.onAfterResponse({ as: 'global' }, (ctx) => {
    const { request, route, set, responseValue, params } = ctx as unknown as {
      request: Request
      route?: string
      set: { status?: number | string }
      responseValue: unknown
      params?: Record<string, string>
    }
    workEnded(registry, forgetWork(request))
    const context = getContext()
    reportRepeatedQueries(registry, logger, context, { method: request.method, route })
    if (didTimeOut(request)) return // already logged as 408 when it was cut short
    if (isStartRequest(request)) return
    if (!lines) return
    const status = responseStatus(set, responseValue)
    const started = starts.get(request)
    const durationMs =
      started !== undefined ? Math.round((performance.now() - started) * 100) / 100 : undefined
    const slow = lines.slowMs !== undefined && durationMs !== undefined && durationMs > lines.slowMs
    // failures and slow requests are always written; a share of the rest when sampling
    if (status < 400 && !slow && lines.sampleRate < 1 && Math.random() >= lines.sampleRate) return
    const level =
      status >= 500
        ? 'error'
        : slow
          ? 'warn'
          : status < 400 && route && quiet.has(route)
            ? 'debug'
            : 'info'
    logger[level]('request', {
      method: request.method,
      path: hideParams(pathOf(request.url), positionsOf(route, params)),
      ...(route && { route }),
      status,
      ...(durationMs !== undefined && { durationMs }),
      ...(slow && { slow: true, ...queriesTaken(context) }),
    })
  }) as unknown as App
}
