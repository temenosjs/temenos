import { createHash, timingSafeEqual } from 'node:crypto'
import type { AnyElysia } from 'elysia'
import type { AppConfig } from '../app/config'
import { renderEventLoopMetrics } from '../app/event-loop'
import { getContext } from '../context'
import { renderDatabaseMetrics } from '../database/metrics'
import { renderQueryMetrics } from '../database/queries'
import { NotFoundException, UnauthorizedException } from '../errors'
import { renderBrokerMetrics } from '../events/broker'
import { renderJobMetrics } from '../jobs/metrics'
import { renderAppMetrics } from '../metrics'
import { checkHealth, type Registry } from '../plugins/registry'
import { cameThroughGateway } from './auth'
import { heapSnapshot, heapSummary } from './heap'
import { createMetrics } from './metrics'
import { renderRateLimitMetrics } from './rate-limit'
import { responseStatus } from './response-status'
import { isStartRequest } from './start-request'

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * Throws 401 unless the request carries `Authorization: Bearer <token>`. No token: open. A request
 * from outside passed on by a gateway is `404`, whatever the path: these routes are for the
 * orchestrator and the monitor inside the network, and a gateway only knows their default paths.
 */
function requireToken(request: Request, token: string | undefined): void {
  if (cameThroughGateway(getContext())) throw new NotFoundException()
  if (!token) return
  const given = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
  if (!timingSafeEqual(digest(given), digest(token))) {
    throw new UnauthorizedException('A valid token is required')
  }
}

/** Hidden from the API reference and outside the app's rate limit: probes and scrapers call often. */
const detail = { hide: true, 'x-rate-limit': false } as never

/**
 * `/health`, `/ready` and `/metrics` (DESIGN §17), as configured by `createApp({ ops })`. `/health`
 * says the process is up. `/ready` runs every plugin's health check and answers 503 when one fails,
 * and once shutdown began, so a load balancer stops sending traffic. `/metrics` is Prometheus text
 * with request count, errors and latency per route, requests in flight and process figures.
 */
export function operations<const App extends AnyElysia>(
  app: App,
  config: AppConfig,
  registry: Registry,
): App {
  const { health, ready, metrics: metricsRoute, heap } = config.ops
  const production = process.env.NODE_ENV === 'production'

  if (health) {
    app.get(
      health.path,
      ({ request }) => {
        requireToken(request, health.token)
        return { status: 'ok' }
      },
      { detail },
    )
  }

  if (ready) {
    app.get(
      ready.path,
      async ({ request, set }) => {
        requireToken(request, ready.token)
        if (registry.stopping) {
          set.status = 503
          return { status: 'stopping', checks: [] }
        }
        const results = await checkHealth(registry)
        const checks = results.map((r) => ({
          plugin: r.plugin,
          ok: r.ok,
          // the reason can name hosts or credentials: only outside production
          ...(!r.ok && r.error && !production && { error: r.error }),
        }))
        const failing = checks.some((c) => !c.ok)
        if (failing) set.status = 503
        return { status: failing ? 'unavailable' : 'ok', checks }
      },
      { detail },
    )
  }

  if (heap) {
    app
      .get(
        heap.path,
        ({ request }) => {
          requireToken(request, heap.token)
          return heapSummary()
        },
        { detail },
      )
      .get(
        `${heap.path}/snapshot`,
        ({ request }) => {
          requireToken(request, heap.token)
          registry.logger.warn('writing a heap snapshot: the app answers nothing until it is done')
          return heapSnapshot()
        },
        { detail },
      )
  }

  if (metricsRoute) {
    const metrics = createMetrics()
    if (production && !metricsRoute.token) {
      registry.logger.warn(
        'ops.metrics is on with no token: anyone who can reach it can read it. Set METRICS_TOKEN or ops: { metrics: { token } }.',
      )
    }
    const skipped = new Set(
      [
        health?.path,
        ready?.path,
        metricsRoute.path,
        ...(heap ? [heap.path, `${heap.path}/snapshot`] : []),
      ].filter((p): p is string => !!p),
    )
    const starts = new WeakMap<Request, number>()
    app
      .onRequest(({ request }) => {
        starts.set(request, performance.now())
        metrics.started()
      })
      .onAfterResponse({ as: 'global' }, (ctx) => {
        const { request, route, set, responseValue } = ctx as unknown as {
          request: Request
          route?: string
          set: { status?: number | string }
          responseValue: unknown
        }
        const started = starts.get(request)
        starts.delete(request)
        // no way to tell the pattern of a path nothing matched without letting clients grow the labels
        const label = route || 'unmatched'
        if (skipped.has(label) || isStartRequest(request)) {
          metrics.ignored()
          return
        }
        const status = responseStatus(set, responseValue)
        metrics.finished(
          request.method,
          label,
          status,
          started === undefined ? 0 : (performance.now() - started) / 1000,
        )
      })
    app.get(
      metricsRoute.path,
      async ({ request }) => {
        requireToken(request, metricsRoute.token)
        const [broker, jobs] = await Promise.all([
          renderBrokerMetrics(registry),
          renderJobMetrics(registry),
        ])
        return new Response(
          metrics.render() +
            renderEventLoopMetrics(registry) +
            renderDatabaseMetrics(registry) +
            renderQueryMetrics(registry) +
            renderRateLimitMetrics(registry) +
            broker +
            jobs +
            renderAppMetrics(),
          {
            headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' },
          },
        )
      },
      { detail },
    )
  }
  return app
}
