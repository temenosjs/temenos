import type { AnyElysia } from 'elysia'
import type {
  AppConfig,
  RateLimitApiKey,
  RateLimitOptions,
  RateLimitRequest,
  RateLimitSetting,
  ResolvedRateLimit,
} from '../app/config'
import { resolveRateLimits } from '../app/config'
import { sharedCounterOf } from '../cache'
import { type AuthUser, currentTenant, currentUser } from '../context'
import { HttpException } from '../errors'
import { TemenosConfigError } from '../errors/config-error'
import type { CacheProvider } from '../plugins/contracts'
import { currentRegistry, warnOnce, warnPerInstance } from '../plugins/registry'
import { API_KEY_OF_USER } from '../services/token'
import { routeMethod } from './route-method'

type RouteInfo = { method: string; path: string; hooks?: { detail?: Record<string, unknown> } }

/** Where the route's resolved limits ride on its `detail['x-rate-limit']`; JSON (OpenAPI) skips it. */
const RESOLVED = Symbol('temenos.rateLimits')

/**
 * What a store answers for one hit: the window's count, the previous window's (sliding windows
 * only, `0` otherwise) and when the window began, in ms since the epoch.
 */
interface Hit {
  count: number
  previous: number
  start: number
}

/** Windows in `Map`s. Expired entries are swept at most once a minute, from a request. */
function memoryStore(): { hit(key: string, windowMs: number, sliding: boolean): Hit } {
  // fixed: a window opens at the client's first request
  const fixed = new Map<string, Hit & { end: number }>()
  // sliding: windows line up with the clock, so the previous one is known
  const sliding = new Map<string, Hit & { end: number }>()
  let nextSweep = 0
  return {
    hit(key, windowMs, slide) {
      const now = Date.now()
      if (now >= nextSweep) {
        nextSweep = now + 60_000
        for (const [k, w] of fixed) if (w.end <= now) fixed.delete(k)
        // a sliding window still matters while it is the previous one
        for (const [k, w] of sliding) if (w.end + windowMs <= now) sliding.delete(k)
      }
      if (!slide) {
        const found = fixed.get(key)
        if (found && found.end > now) {
          found.count++
          return found
        }
        const fresh = { count: 1, previous: 0, start: now, end: now + windowMs }
        fixed.set(key, fresh)
        return fresh
      }
      const start = Math.floor(now / windowMs) * windowMs
      const found = sliding.get(key)
      if (found && found.start === start) {
        found.count++
        return found
      }
      const previous = found && found.start === start - windowMs ? found.count : 0
      const fresh = { count: 1, previous, start, end: start + windowMs }
      sliding.set(key, fresh)
      return fresh
    },
  }
}

type Counter = Required<Pick<CacheProvider, 'increment'>> & Pick<CacheProvider, 'count'>

/**
 * Windows kept by the app's `Cache` provider, so every instance counts the same client. The key
 * carries the window number, so the window ends at the same moment for every instance. A sliding
 * window also reads the previous window's counter, which is why it lives for two windows.
 */
async function cacheHit(counter: Counter, key: string, windowMs: number, slide: boolean) {
  const window = Math.floor(Date.now() / windowMs)
  const seconds = Math.max(1, Math.ceil(windowMs / 1000))
  const name = (n: number) => `temenos:rl:${key}:${n}`
  if (!slide || !counter.count) {
    const count = await counter.increment(name(window), { ttl: seconds })
    return { count, previous: 0, start: window * windowMs }
  }
  const [count, previous] = await Promise.all([
    counter.increment(name(window), { ttl: seconds * 2 }),
    counter.count(name(window - 1)),
  ])
  return { count, previous, start: window * windowMs }
}

/** How a hit compares with its budget. Times are ms since the epoch. */
interface Verdict {
  max: number
  used: number
  /** When the window ends: the `RateLimit-Reset` header. */
  resetAt: number
  /** When a refused client may try again; `0` when the request is allowed. */
  retryAt: number
}

function judge({ count, previous, start }: Hit, max: number, windowMs: number, slide: boolean) {
  const now = Date.now()
  const elapsed = now - start
  // the previous window counts for the share of it still inside the last `per`
  const used = previous * Math.max(0, 1 - elapsed / windowMs) + count
  const resetAt = start + windowMs
  let retryAt = 0
  if (used > max) {
    if (!slide) retryAt = resetAt
    else if (count + 1 <= max && previous > 0)
      // later in this window, once enough of the previous one has slid out
      retryAt = start + windowMs * (1 - (max - count - 1) / previous)
    // in the next window, where this one becomes the previous
    else retryAt = resetAt + windowMs * Math.max(0, 1 - (max - 1) / count)
  }
  return { max, used, resetAt, retryAt: retryAt && Math.max(retryAt, now + 1) }
}

const seconds = (at: number) => String(Math.max(1, Math.ceil((at - Date.now()) / 1000)))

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

/** What OpenAPI shows of one limit. A function `max` is left out; a function `by` shows as `'custom'`. */
function summary(options: RateLimitOptions) {
  return {
    ...(typeof options.max === 'number' && { max: options.max }),
    per: options.per,
    ...(options.by && { by: typeof options.by === 'function' ? 'custom' : options.by }),
    ...(options.algorithm && { algorithm: options.algorithm }),
  }
}

/**
 * Validates a route's `rateLimit` option when the route is declared, so a typo fails at startup.
 * Returns what is written to the route's `detail` (and so into OpenAPI), carrying the checked
 * limits, functions included, under a symbol that JSON leaves out.
 */
export function routeRateLimitDetail(option: false | RateLimitSetting): false | object {
  if (option === false) return false
  const resolved = resolveRateLimits(option, 'The route rateLimit option')
  const shown: object = Array.isArray(option)
    ? option.map(summary)
    : summary(option as RateLimitOptions)
  Object.defineProperty(shown, RESOLVED, { value: resolved, enumerable: false })
  return shown
}

/** The route's limits from its `detail`: `false` when exempt, `undefined` when it has none. */
function limitsOf(marked: unknown): readonly ResolvedRateLimit[] | false | undefined {
  if (marked === undefined || marked === false) return marked
  const carried = (marked as { [RESOLVED]?: ResolvedRateLimit[] })[RESOLVED]
  if (carried) return carried
  // a detail copied on the way lost the symbol: what it shows is the option itself
  return resolveRateLimits(marked as RateLimitSetting, 'rateLimit')
}

/** The API key on a user, as `@temenosjs/api-keys` leaves it there. */
function apiKeyOf(user: AuthUser | null): RateLimitApiKey | null {
  const info = (user as { [API_KEY_OF_USER]?: Record<string, unknown> } | null)?.[API_KEY_OF_USER]
  if (!info || typeof info !== 'object') return null
  return {
    id: typeof info.id === 'string' ? info.id : null,
    prefix: typeof info.prefix === 'string' ? info.prefix : '',
    data: info.data,
  }
}

/** Under which name `limit` counts this request; `null` leaves it out of the limit. */
function subjectOf(
  limit: ResolvedRateLimit,
  ask: () => RateLimitRequest,
): string | null | Promise<string | null> {
  const by = limit.by
  if (typeof by === 'function') {
    const named = by(ask())
    const label = (value: unknown) => {
      if (value === null || value === undefined || value === '') return null
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new TemenosConfigError(
          `rateLimit by: the function returned ${typeof value}; return a string, or null to leave the request out of this limit.`,
        )
      }
      return `by:${value}`
    }
    return named instanceof Promise ? named.then(label) : label(named)
  }
  const request = ask()
  if (by === 'user' && request.user) return `user:${request.user.id}`
  if (by === 'tenant' && request.tenant) return `tenant:${request.tenant}`
  if (by === 'apiKey' && request.apiKey) {
    const key = request.apiKey
    return key.id ? `key:${key.prefix}:${key.id}` : `key:${key.prefix}:user:${request.user?.id}`
  }
  return `ip:${request.ip}`
}

/** The budget of `limit` for this request; `Infinity` leaves it out of the limit. */
function maxOf(limit: ResolvedRateLimit, ask: () => RateLimitRequest): number | Promise<number> {
  if (typeof limit.max !== 'function') return limit.max
  const check = (max: number) => {
    if ((Number.isInteger(max) && max >= 0) || max === Number.POSITIVE_INFINITY) return max
    throw new TemenosConfigError(
      `rateLimit max: the function returned ${String(max)}; return a whole number, 0 or more, or Infinity for no limit.`,
    )
  }
  const max = limit.max(ask())
  return max instanceof Promise ? max.then(check) : check(max)
}

/**
 * Rate limiting for `createApp()` (DESIGN §16, ADR-041, ADR-152): the app's default budgets,
 * replaced per route by the `rateLimit` option. A global `onTransform`, so it counts a request
 * before its body is validated or its login checked, which is what makes guessing expensive. The
 * user and the tenant are known by then: they are found in derives added before this hook.
 *
 * Not covered: a request to a path with no route (404) never reaches this hook.
 */
export function rateLimiting<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const { rateLimit: fallback, trustProxy } = config.security
  const memory = memoryStore()
  const perRoute = new Map<string, readonly ResolvedRateLimit[] | false | undefined>()

  const routeLimits = (method: string, route: string) => {
    const key = `${method} ${route}`
    if (perRoute.has(key)) return perRoute.get(key)
    const found = (app as unknown as { routes: RouteInfo[] }).routes.find(
      (r) => (r.method === method || r.method === 'ALL') && r.path === route,
    )
    const own = limitsOf(found?.hooks?.detail?.['x-rate-limit'])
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
    const registry = currentRegistry()
    // behind a proxy with trustProxy off, every client is the proxy's one address
    if (
      trustProxy === 0 &&
      registry &&
      !registry.warned?.has('trust-proxy') &&
      process.env.NODE_ENV === 'production' &&
      request.headers.has('x-forwarded-for')
    )
      warnOnce(
        registry,
        'trust-proxy',
        'Requests arrive with X-Forwarded-For but trustProxy is off, so the rate limit and currentRequest().ip see the address of the proxy, and every client behind it shares one budget. If a proxy or load balancer is in front of the app, set TRUST_PROXY=1 (or the number of proxies), or createApp({ security: { trustProxy } }).',
      )
    const own = routeLimits(routeMethod(request), route)
    if (own === false) return
    const limits = own ?? fallback
    if (!limits) return

    // a scope for a route with its own budget: it counts on its own; the app-wide budget counts
    // the client overall
    const counter = registry && sharedCounterOf(registry)
    if (!counter) {
      if (registry) warnPerInstance(registry, 'Rate limit counters')
      // the usual case, kept free of closures: one fixed budget by address or user, in memory
      const only = limits.length === 1 ? (limits[0] as ResolvedRateLimit) : undefined
      if (only && typeof only.max === 'number' && (only.by === 'ip' || only.by === 'user')) {
        const user = only.by === 'user' ? currentUser() : null
        const who = user ? `user:${user.id}` : `ip:${clientAddress(request, server, trustProxy)}`
        const key = own ? `${request.method} ${route}|${who}` : who
        const hit = memory.hit(key, only.windowMs, only.sliding)
        return apply([judge(hit, only.max, only.windowMs, only.sliding)], set)
      }
    }

    let asked: RateLimitRequest | undefined
    const ask = (): RateLimitRequest => {
      if (asked) return asked
      const user = currentUser()
      asked = {
        request,
        // read by name, not `ctx.body`: Elysia reads hook sources to decide which routes parse a body
        body: (ctx as unknown as Record<string, unknown>)[BODY],
        ip: clientAddress(request, server, trustProxy),
        user,
        tenant: currentTenant(),
        apiKey: apiKeyOf(user),
      }
      return asked
    }
    const scope = own ? `${request.method} ${route}|` : ''
    if (counter && !counter.count && registry && limits.some((l) => l.sliding))
      warnOnce(
        registry,
        'rate-limit-sliding',
        "rateLimit algorithm 'sliding': the cache provider cannot read a counter, so fixed windows are used. Update the cache plugin (@temenosjs/redis or @temenosjs/memcached).",
      )

    // in order, and a refused request stops there: the limits after it do not count it, so a
    // client refused by its own budget does not use up its tenant's
    const verdicts: (Verdict | null)[] = []
    const decide = (
      limit: ResolvedRateLimit,
      i: number,
      who: string | null,
      budget: number,
    ): Verdict | null | Promise<Verdict | null> => {
      if (who === null || budget === Number.POSITIVE_INFINITY) return null
      const key = `${scope}${i ? `${i}|` : ''}${who}`
      if (!counter)
        return judge(
          memory.hit(key, limit.windowMs, limit.sliding),
          budget,
          limit.windowMs,
          limit.sliding,
        )
      // a shared cache that fails lets the request through: a down Redis must not take the app down
      return cacheHit(counter, key, limit.windowMs, limit.sliding).then(
        (hit) => judge(hit, budget, limit.windowMs, limit.sliding && !!counter.count),
        (error) => {
          registry?.logger.warn('rate limit store failed; the request is allowed', { err: error })
          return null
        },
      )
    }
    const next = (i: number): void | Promise<void> => {
      for (; i < limits.length; i++) {
        const limit = limits[i] as ResolvedRateLimit
        const subject = subjectOf(limit, ask)
        const max = maxOf(limit, ask)
        const verdict =
          subject instanceof Promise || max instanceof Promise
            ? Promise.all([subject, max]).then(([who, budget]) => decide(limit, i, who, budget))
            : decide(limit, i, subject, max)
        if (verdict instanceof Promise) {
          const at = i
          return verdict.then((v) => {
            verdicts.push(v)
            if (v?.retryAt) return apply(verdicts, set)
            return next(at + 1)
          })
        }
        verdicts.push(verdict)
        if (verdict?.retryAt) break
      }
      return apply(verdicts, set)
    }
    return next(0)
  }) as unknown as App
}

const BODY = 'body'

/**
 * Writes the `RateLimit-*` headers of the limit closest to its end (the fewest requests left) and
 * refuses the request when any limit is spent, with the latest `Retry-After` among them.
 */
function apply(verdicts: (Verdict | null)[], set: { headers: Record<string, string> }): void {
  let shown: Verdict | undefined
  let remaining = Number.POSITIVE_INFINITY
  let retryAt = 0
  for (const v of verdicts) {
    if (!v) continue
    const left = Math.max(0, v.max - Math.ceil(v.used))
    if (left < remaining) {
      remaining = left
      shown = v
    }
    if (v.retryAt > retryAt) retryAt = v.retryAt
  }
  if (!shown) return
  set.headers['ratelimit-limit'] = String(shown.max)
  set.headers['ratelimit-remaining'] = String(remaining)
  set.headers['ratelimit-reset'] = seconds(shown.resetAt)
  if (retryAt) {
    set.headers['retry-after'] = seconds(retryAt)
    throw new HttpException('Too many requests, try again later', 429, { code: 'RATE_LIMITED' })
  }
}
