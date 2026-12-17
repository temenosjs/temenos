import type { AnyElysia } from 'elysia'
import type { AppConfig, RateLimitOptions } from '../app/config'
import { resolveRateLimit } from '../app/config'
import { sharedCounterOf } from '../cache'
import { currentUser } from '../context'
import { HttpException } from '../errors'
import { currentRegistry, warnPerInstance } from '../plugins/registry'
import { routeMethod } from './route-method'

type Resolved = { max: number; windowMs: number; by: 'ip' | 'user' }
type RouteInfo = { method: string; path: string; hooks?: { detail?: Record<string, unknown> } }

/** What a store answers for one hit. */
interface Hit {
  count: number
  /** When the window ends, in ms since the epoch. */
  resetAt: number
}

/** Fixed windows in a `Map`. Expired entries are swept at most once a minute, from a request. */
function memoryStore(): { hit(key: string, windowMs: number): Hit } {
  const windows = new Map<string, Hit>()
  let nextSweep = 0
  return {
    hit(key, windowMs) {
      const now = Date.now()
      if (now >= nextSweep) {
        nextSweep = now + 60_000
        for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k)
      }
      const found = windows.get(key)
      if (found && found.resetAt > now) {
        found.count++
        return found
      }
      const fresh = { count: 1, resetAt: now + windowMs }
      windows.set(key, fresh)
      return fresh
    },
  }
}

/**
 * Fixed windows kept by the app's `Cache` provider, so every instance counts the same client. The
 * key carries the window number, so the window ends at the same moment for every instance.
 */
function cacheStore(counter: { increment(key: string, o: { ttl: number }): Promise<number> }): {
  hit(key: string, windowMs: number): Promise<Hit>
} {
  return {
    async hit(key, windowMs) {
      const window = Math.floor(Date.now() / windowMs)
      const count = await counter.increment(`temenos:rl:${key}:${window}`, {
        ttl: Math.max(1, Math.ceil(windowMs / 1000)),
      })
      return { count, resetAt: (window + 1) * windowMs }
    },
  }
}

/**
 * The address of the client. With no trusted proxy it is the connection's, because
 * `X-Forwarded-For` is typed by whoever calls. With `proxies` in front, the entry that many places
 * from the right is the one our own proxy wrote; anything left of it is the client's claim.
 */
export function clientAddress(
  request: Request,
  server: { requestIP?(request: Request): { address: string } | null } | null | undefined,
  proxies: number,
): string {
  if (proxies > 0) {
    const forwarded = request.headers.get('x-forwarded-for')
    if (forwarded) {
      const hops = forwarded.split(',').map((h) => h.trim())
      const at = hops[hops.length - proxies]
      if (at) return at
    }
  }
  return server?.requestIP?.(request)?.address ?? 'unknown'
}

/**
 * Validates a route's `rateLimit` option when the route is declared, so a typo fails at startup.
 * Returns what is written to the route's `detail` (and so into OpenAPI).
 */
export function routeRateLimitDetail(
  option: false | RateLimitOptions,
): false | { max: number; per: RateLimitOptions['per']; by?: 'ip' | 'user' } {
  if (option === false) return false
  resolveRateLimit(option, 'The route rateLimit option')
  return { max: option.max, per: option.per, ...(option.by && { by: option.by }) }
}

/**
 * Rate limiting for `createApp()` (DESIGN §16, ADR-041): the app's default budget, replaced per
 * route by the `rateLimit` option. A global `onTransform`, so it counts a request before its body is
 * validated or its login checked, which is what makes guessing expensive.
 *
 * Not covered: a request to a path with no route (404) never reaches this hook.
 */
export function rateLimiting<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const { rateLimit: fallback, trustProxy } = config.security
  const memory = memoryStore()
  const perRoute = new Map<string, Resolved | false | undefined>()

  const routeLimit = (method: string, route: string): Resolved | false | undefined => {
    const key = `${method} ${route}`
    if (perRoute.has(key)) return perRoute.get(key)
    const found = (app as unknown as { routes: RouteInfo[] }).routes.find(
      (r) => (r.method === method || r.method === 'ALL') && r.path === route,
    )
    const marked = found?.hooks?.detail?.['x-rate-limit'] as false | RateLimitOptions | undefined
    const own =
      marked === undefined
        ? undefined
        : marked === false
          ? false
          : resolveRateLimit(marked, 'rateLimit')
    perRoute.set(key, own)
    return own
  }

  return app.onTransform({ as: 'global' }, (ctx) => {
    const { request, route, set, server } = ctx as unknown as {
      request: Request
      route: string
      set: { headers: Record<string, string> }
      server: Parameters<typeof clientAddress>[1]
    }
    const own = routeLimit(routeMethod(request), route)
    if (own === false) return
    const limit = own ?? fallback
    if (!limit) return

    const user = limit.by === 'user' ? currentUser() : undefined
    const who = user ? `user:${user.id}` : `ip:${clientAddress(request, server, trustProxy)}`
    // a route with its own budget counts on its own; the app-wide budget counts the client overall
    const key = own ? `${request.method} ${route}|${who}` : who
    const apply = ({ count, resetAt }: Hit) => {
      const resetIn = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
      set.headers['ratelimit-limit'] = String(limit.max)
      set.headers['ratelimit-remaining'] = String(Math.max(0, limit.max - count))
      set.headers['ratelimit-reset'] = String(resetIn)
      if (count > limit.max) {
        set.headers['retry-after'] = String(resetIn)
        throw new HttpException('Too many requests, try again later', 429, { code: 'RATE_LIMITED' })
      }
    }
    const registry = currentRegistry()
    const counter = registry && sharedCounterOf(registry)
    if (!counter) {
      // the memory store answers at once
      if (registry) warnPerInstance(registry, 'Rate limit counters')
      return apply(memory.hit(key, limit.windowMs) as Hit)
    }
    // a shared cache that fails lets the request through: a down Redis must not take the app down
    return cacheStore(counter)
      .hit(key, limit.windowMs)
      .then(apply, (error) => {
        registry.logger.warn('rate limit store failed; the request is allowed', { err: error })
      })
  }) as unknown as App
}
