import { isIP } from 'node:net'
import type { AnyElysia } from 'elysia'
import type {
  AppConfig,
  RateLimitApiKey,
  RateLimitEntry,
  RateLimitRequest,
  RateLimitSetting,
  ResolvedRateLimit,
} from '../app/config'
import { resolveRateLimits } from '../app/config'
import { sharedCounterOf } from '../cache'
import { type AuthUser, currentTenant, currentUser } from '../context'
import { HttpException } from '../errors'
import { TemenosConfigError } from '../errors/config-error'
import { header, labelsText } from '../metrics/text'
import type { CacheProvider } from '../plugins/contracts'
import { currentRegistry, type Registry, warnOnce, warnPerInstance } from '../plugins/registry'
import { API_KEY_OF_USER } from '../services/token'
import { routeFor, routeMethod } from './route-method'

type RouteInfo = { method: string; path: string; hooks?: { detail?: Record<string, unknown> } }
type Server = { requestIP?(request: Request): { address: string } | null } | null | undefined
type Headers = { headers: Record<string, string> }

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

/** The most windows the memory store keeps of each kind. */
export const MEMORY_WINDOWS = 100_000

/** Changes on each start, so nobody outside can tell which clients would share a counter. */
const SHARE_SEED = Math.floor(Math.random() * 0x7fffffff)

interface Windows {
  // fixed: a window opens at the client's first request
  fixed: Map<string, Hit & { end: number }>
  // sliding: windows line up with the clock, so the previous one is known
  sliding: Map<string, Hit & { end: number; windowMs: number }>
}

/**
 * Windows in `Map`s. Expired entries are swept at most once a minute, from a request. Each table
 * holds at most `cap` windows, so a limit counted by a name the client chooses (the email a login
 * is for) cannot fill the memory.
 *
 * A window that still runs is never dropped to make room: whoever could fill the table could
 * otherwise wipe a counter and start its budget again. While a table is full, a client that has
 * no window yet is counted in one of a fixed number of shared counters (a tenth of the cap, per
 * window length) until windows end. Sharing can only refuse sooner, never later. `onFull` is told
 * the first time it happens.
 */
export function memoryStore(
  cap = MEMORY_WINDOWS,
  onFull?: () => void,
): {
  hit(key: string, windowMs: number, sliding: boolean, cost: number): Hit
} {
  const own: Windows = { fixed: new Map(), sliding: new Map() }
  const shared: Windows = { fixed: new Map(), sliding: new Map() }
  const sharedCounters = Math.max(1, Math.floor(cap / 10))
  let nextSweep = 0
  /** When a full table is next searched for ended windows (not on every request). */
  const nextRoom = { fixed: 0, sliding: 0 }
  let told = false

  const sweep = (tables: Windows, now: number) => {
    for (const [k, w] of tables.fixed) if (w.end <= now) tables.fixed.delete(k)
    // a sliding window still matters while it is the previous one
    for (const [k, w] of tables.sliding) if (w.end + w.windowMs <= now) tables.sliding.delete(k)
  }

  /** Whether a new window fits; a full table is searched for ended ones at most once a second. */
  const room = (kind: 'fixed' | 'sliding', now: number): boolean => {
    if (own[kind].size < cap) return true
    if (now >= nextRoom[kind]) {
      nextRoom[kind] = now + 1_000
      if (kind === 'fixed') {
        for (const [k, w] of own.fixed) if (w.end <= now) own.fixed.delete(k)
      } else {
        for (const [k, w] of own.sliding) if (w.end + w.windowMs <= now) own.sliding.delete(k)
      }
      if (own[kind].size < cap) return true
    }
    if (!told) {
      told = true
      onFull?.()
    }
    return false
  }

  const sharedKey = (key: string, windowMs: number) =>
    `${windowMs}:${Number(BigInt(Bun.hash(key, SHARE_SEED)) % BigInt(sharedCounters))}`

  const count = (
    tables: Windows,
    key: string,
    windowMs: number,
    slide: boolean,
    cost: number,
    now: number,
  ): Hit => {
    if (!slide) {
      const found = tables.fixed.get(key)
      if (found && found.end > now) {
        found.count += cost
        return found
      }
      if (!found && tables === own && !room('fixed', now))
        return count(shared, sharedKey(key, windowMs), windowMs, slide, cost, now)
      const fresh = { count: cost, previous: 0, start: now, end: now + windowMs }
      tables.fixed.set(key, fresh)
      return fresh
    }
    const start = Math.floor(now / windowMs) * windowMs
    const found = tables.sliding.get(key)
    if (found && found.start === start) {
      found.count += cost
      return found
    }
    if (!found && tables === own && !room('sliding', now))
      return count(shared, sharedKey(key, windowMs), windowMs, slide, cost, now)
    const previous = found && found.start === start - windowMs ? found.count : 0
    const fresh = { count: cost, previous, start, end: start + windowMs, windowMs }
    tables.sliding.set(key, fresh)
    return fresh
  }

  return {
    hit(key, windowMs, slide, cost) {
      const now = Date.now()
      if (now >= nextSweep) {
        nextSweep = now + 60_000
        sweep(own, now)
        sweep(shared, now)
      }
      return count(own, key, windowMs, slide, cost, now)
    },
  }
}

type Counter = Required<Pick<CacheProvider, 'increment'>> &
  Pick<CacheProvider, 'count' | 'incrementBy'>

/** Adds `cost` to a shared counter: at once when the provider can, else one by one. */
async function add(counter: Counter, key: string, cost: number, ttl: number): Promise<number> {
  if (cost === 1) return counter.increment(key, { ttl })
  if (counter.incrementBy) return counter.incrementBy(key, cost, { ttl })
  const counts = await Promise.all(
    Array.from({ length: cost }, () => counter.increment(key, { ttl })),
  )
  return Math.max(...counts)
}

/**
 * Windows kept by the app's `Cache` provider, so every instance counts the same client. The key
 * carries the window number, so the window ends at the same moment for every instance. A sliding
 * window also reads the previous window's counter, which is why it lives for two windows.
 */
async function cacheHit(
  counter: Counter,
  key: string,
  windowMs: number,
  slide: boolean,
  cost: number,
): Promise<Hit> {
  const window = Math.floor(Date.now() / windowMs)
  const seconds = Math.max(1, Math.ceil(windowMs / 1000))
  const name = (n: number) => `temenos:rl:${key}:${n}`
  if (cost === 0) {
    // a free request is not counted, but is still told where the budget stands
    const [count, previous] = await Promise.all([
      counter.count ? counter.count(name(window)) : 0,
      slide && counter.count ? counter.count(name(window - 1)) : 0,
    ])
    return { count, previous, start: window * windowMs }
  }
  if (!slide || !counter.count) {
    const count = await add(counter, name(window), cost, seconds)
    return { count, previous: 0, start: window * windowMs }
  }
  const [count, previous] = await Promise.all([
    add(counter, name(window), cost, seconds * 2),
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
  /** Set on a refused request: what refused it, for the error and `/metrics`. */
  refused?: { code: 'RATE_LIMITED' | 'CONCURRENCY_LIMITED' | 'RATE_LIMIT_UNAVAILABLE'; by: string }
}

function judge(
  { count, previous, start }: Hit,
  max: number,
  windowMs: number,
  slide: boolean,
  by: string,
): Verdict {
  const now = Date.now()
  const elapsed = now - start
  // the previous window counts for the share of it still inside the last `per`
  const used = previous * Math.max(0, 1 - elapsed / windowMs) + count
  const resetAt = start + windowMs
  if (used <= max) return { max, used, resetAt, retryAt: 0 }
  let retryAt: number
  if (!slide) retryAt = resetAt
  else if (count + 1 <= max && previous > 0)
    // later in this window, once enough of the previous one has slid out
    retryAt = start + windowMs * (1 - (max - count - 1) / previous)
  // in the next window, where this one becomes the previous
  else retryAt = resetAt + windowMs * Math.max(0, 1 - (max - 1) / count)
  return {
    max,
    used,
    resetAt,
    retryAt: Math.max(retryAt, now + 1),
    refused: { code: 'RATE_LIMITED', by },
  }
}

const seconds = (at: number) => String(Math.max(1, Math.ceil((at - Date.now()) / 1000)))

/**
 * The address in one `X-Forwarded-For` entry, without what some proxies write around it: a port
 * (`203.0.113.7:51234`), brackets (`[2001:db8::1]`) or both (`[2001:db8::1]:443`). One client is
 * then one address whatever port its connection came from. `undefined` when the entry is not an
 * address, so the caller falls back to the connection's.
 */
export function forwardedAddress(entry: string | undefined): string | undefined {
  if (!entry) return undefined
  let address = entry
  if (address.startsWith('[')) {
    const end = address.indexOf(']')
    if (end === -1 || !/^(?::\d{1,5})?$/.test(address.slice(end + 1))) return undefined
    address = address.slice(1, end)
  } else if (address.includes('.') && address.indexOf(':') === address.lastIndexOf(':')) {
    // one colon after a dotted address: its port
    address = address.replace(/:\d{1,5}$/, '')
  }
  return isIP(address.split('%')[0] as string) === 0 ? undefined : address
}

/**
 * The address of the client. With no trusted proxy it is the connection's, because
 * `X-Forwarded-For` is typed by whoever calls. With `proxies` in front, the entry that many places
 * from the right is the one our own proxy wrote; anything left of it is the client's claim. An
 * entry that is not an address counts as missing.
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
      const at = forwardedAddress(hops[hops.length - proxies])
      if (at) return at
    }
  }
  return server?.requestIP?.(request)?.address ?? 'unknown'
}

/**
 * The name an address is counted under. An IPv4 address is itself. An IPv6 address is its first 64
 * bits: a connection is given at least that many addresses, so counted one by one a single client
 * would never reach a limit. An IPv4 address written as IPv6 (`::ffff:203.0.113.7`) is the IPv4 one.
 */
export function addressBucket(address: string): string {
  if (!address.includes(':')) return address
  let text = (address.split('%')[0] as string).toLowerCase()
  // an IPv4 address at the end (`::ffff:203.0.113.7`) is two groups
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number]
    if (a > 255 || b > 255 || c > 255 || d > 255) return address
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return address
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0
  if (fill < 0) return address
  const groups = [...left, ...Array<string>(fill).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return address
  const n = groups.map((group) => Number.parseInt(group, 16)) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  if (n[0] === 0 && n[1] === 0 && n[2] === 0 && n[3] === 0 && n[4] === 0 && n[5] === 0xffff) {
    return `${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`
  }
  return `${n
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`
}

/** What OpenAPI shows of one limit. A function is left out, or shown as `'custom'` for `by`. */
function summary(options: RateLimitEntry) {
  const by = options.by && { by: typeof options.by === 'function' ? 'custom' : options.by }
  if ('concurrent' in options)
    return {
      ...(typeof options.concurrent === 'number' && { concurrent: options.concurrent }),
      ...by,
    }
  return {
    ...(typeof options.max === 'number' && { max: options.max }),
    per: options.per,
    ...by,
    ...(options.algorithm && { algorithm: options.algorithm }),
    ...(typeof options.cost === 'number' && options.cost !== 1 && { cost: options.cost }),
  }
}

/**
 * Validates a route's `rateLimit` option when the route is declared, so a typo fails at startup.
 * Returns what is written to the route's `detail` (and so into OpenAPI), carrying the checked
 * limits, functions included, under a symbol that JSON leaves out.
 */
export function routeRateLimitDetail(option: false | RateLimitSetting): false | object {
  if (option === false) return false
  const resolved = resolveRateLimits(option, 'The route rateLimit option', true)
  const shown: object = Array.isArray(option)
    ? option.map(summary)
    : summary(option as RateLimitEntry)
  Object.defineProperty(shown, RESOLVED, { value: resolved, enumerable: false })
  return shown
}

/** The route's limits from its `detail`: `false` when exempt, `undefined` when it has none. */
function limitsOf(marked: unknown): readonly ResolvedRateLimit[] | false | undefined {
  if (marked === undefined || marked === false) return marked
  const carried = (marked as { [RESOLVED]?: ResolvedRateLimit[] })[RESOLVED]
  if (carried) return carried
  // a detail copied on the way lost the symbol: what it shows is the option itself
  return resolveRateLimits(marked as RateLimitSetting, 'rateLimit', true)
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

/** The `/metrics` label of a limit's `by`. */
const byLabel = (limit: ResolvedRateLimit) => (typeof limit.by === 'function' ? 'custom' : limit.by)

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
  return `ip:${addressBucket(request.ip)}`
}

/** A whole number from a limit's function, or a `500`: the app's bug, not the client's. */
function countOf(
  value: number | ((request: RateLimitRequest) => number | Promise<number>),
  name: string,
  ask: () => RateLimitRequest,
): number | Promise<number> {
  if (typeof value !== 'function') return value
  const check = (n: number) => {
    if ((Number.isInteger(n) && n >= 0) || (name !== 'cost' && n === Number.POSITIVE_INFINITY))
      return n
    throw new TemenosConfigError(
      `rateLimit ${name}: the function returned ${String(n)}; return a whole number, 0 or more${name === 'cost' ? '' : ', or Infinity for no limit'}.`,
    )
  }
  const n = value(ask())
  return n instanceof Promise ? n.then(check) : check(n)
}

/** Refusals and store failures, per app, for `/metrics`. */
interface Figures {
  refused: Map<string, number>
  storeErrors: number
}
const figures = new WeakMap<Registry, Figures>()
function figuresOf(registry: Registry): Figures {
  let found = figures.get(registry)
  if (!found) {
    found = { refused: new Map(), storeErrors: 0 }
    figures.set(registry, found)
  }
  return found
}

/** The rate-limit lines of `/metrics`: requests refused by route and limit kind, store failures. */
export function renderRateLimitMetrics(registry: Registry): string {
  const state = figures.get(registry)
  const out = [
    ...header(
      'temenos_rate_limited_total',
      'counter',
      'Requests refused by a rate or concurrency limit',
    ),
  ]
  for (const [labels, n] of state?.refused ?? [])
    out.push(`temenos_rate_limited_total${labels} ${n}`)
  out.push(
    ...header(
      'temenos_rate_limit_store_errors_total',
      'counter',
      'Times the shared rate-limit store failed and the fallback was used',
    ),
    `temenos_rate_limit_store_errors_total ${state?.storeErrors ?? 0}`,
  )
  return `${out.join('\n')}\n`
}

/** Requests in flight per name, in this process, and what each request holds. */
const holding = new WeakMap<Request, { counts: Map<string, number>; key: string }[]>()

/** Gives back the in-flight places of a request: an `afterResponse` hook. */
export const releaseHook = (({ request }: { request: Request }) => release(request)) as never

function release(request: Request): void {
  const held = holding.get(request)
  if (!held) return
  holding.delete(request)
  for (const { counts, key } of held) {
    const n = (counts.get(key) ?? 1) - 1
    if (n <= 0) counts.delete(key)
    else counts.set(key, n)
  }
}

/** A route's limits, each with the prefix of its counter's name. */
type Plan = readonly { limit: ResolvedRateLimit; prefix: string }[]

/** Checks a request against the limits of its route, or of the app for a path with no route. */
type Checker = (
  request: Request,
  route: string | null,
  server: Server,
  set: Headers,
  body: unknown,
) => void | Promise<void>

const checkers = new WeakMap<object, Checker>()

/**
 * Counts a request to a path with no route (`404`) against the app's budgets, so probing for paths
 * is limited too. Called by the error handler; throws the `429` when the budget is spent.
 */
export function countNotFound(
  request: Request,
  server: Server,
  set: Headers,
): void | Promise<void> {
  const app = currentRegistry()?.app
  const check = app && checkers.get(app)
  return check?.(request, null, server, set, undefined)
}

/**
 * Rate limiting for `createApp()` (DESIGN §16, ADR-041, ADR-152): the app's default limits,
 * replaced per route by the `rateLimit` option (an app limit with `always` counts there too). A
 * global `onTransform`, so it counts a request before its body is validated or its login checked,
 * which is what makes guessing expensive. The user and the tenant are known by then: they are
 * found in derives added before this hook. A path with no route is counted by the error handler.
 */
export function rateLimiting<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const { rateLimit: fallback, trustProxy, rateLimitFallback } = config.security
  const memory = memoryStore(MEMORY_WINDOWS, () => {
    const registry = currentRegistry()
    const message = `The rate limit holds ${MEMORY_WINDOWS} counters in memory, the most it keeps. No running counter is dropped; until some end, clients not counted yet share counters, so some of them are refused sooner than their own budget would. A limit counted by something the client chooses (\`by\` an email or a name) grows this way; add a second limit by address to the same route (\`rateLimit: [{ ... by: 'ip' }, { ... by }]\`), or a shared cache (@temenosjs/redis), where the counters expire by themselves.`
    if (registry) warnOnce(registry, 'rate-limit-memory-full', message)
  })
  const inFlight = new Map<string, number>()
  const appPlan: Plan | undefined = fallback?.map((limit, i) => ({
    limit,
    prefix: i ? `${i}|` : '',
  }))
  const alwaysPlan = appPlan?.filter((p) => p.limit.always) ?? []
  const plans = new Map<string, Plan | undefined>()
  let lastStoreWarning = 0

  /** The limits of a route: its own (with the app's `always` ones first), or the app's. */
  const planOf = (method: string, route: string): Plan | undefined => {
    const key = `${method} ${route}`
    if (plans.has(key)) return plans.get(key)
    const found = routeFor((app as unknown as { routes: RouteInfo[] }).routes, method, route)
    const own = limitsOf(found?.hooks?.detail?.['x-rate-limit'])
    const plan: Plan | undefined =
      own === false
        ? undefined
        : own
          ? [
              ...alwaysPlan,
              ...own.map((limit, i) => ({ limit, prefix: `${key}|${i ? `${i}|` : ''}` })),
            ]
          : appPlan
    plans.set(key, plan)
    return plan
  }

  const check: Checker = (request, route, server, set, body) => {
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
    const plan = route === null ? appPlan : planOf(routeMethod(request), route)
    if (!plan || plan.length === 0) return

    const counter = registry && sharedCounterOf(registry)
    if (!counter) {
      if (registry) warnPerInstance(registry, 'Rate limit counters')
      // the usual case, kept free of closures: one fixed budget by address or user, in memory
      const only = plan.length === 1 ? (plan[0] as Plan[number]) : undefined
      const limit = only?.limit
      if (
        only &&
        limit &&
        !limit.concurrent &&
        typeof limit.max === 'number' &&
        limit.cost === 1 &&
        (limit.by === 'ip' || limit.by === 'user')
      ) {
        const user = limit.by === 'user' ? currentUser() : null
        const who = user
          ? `user:${user.id}`
          : `ip:${addressBucket(clientAddress(request, server, trustProxy))}`
        const hit = memory.hit(only.prefix + who, limit.windowMs, limit.sliding, 1)
        return apply(
          [judge(hit, limit.max, limit.windowMs, limit.sliding, limit.by)],
          set,
          registry,
          route,
        )
      }
    }

    let asked: RateLimitRequest | undefined
    const ask = (): RateLimitRequest => {
      if (asked) return asked
      const user = currentUser()
      asked = {
        request,
        body,
        ip: clientAddress(request, server, trustProxy),
        user,
        tenant: currentTenant(),
        apiKey: apiKeyOf(user),
      }
      return asked
    }
    if (counter && !counter.count && registry && plan.some((p) => p.limit.sliding))
      warnOnce(
        registry,
        'rate-limit-sliding',
        "rateLimit algorithm 'sliding': the cache provider cannot read a counter, so fixed windows are used. Update the cache plugin (@temenosjs/redis or @temenosjs/memcached).",
      )

    const storeFailed = (error: unknown) => {
      if (registry) figuresOf(registry).storeErrors++
      const now = Date.now()
      // one line a minute at most: a down Redis must not flood the log
      if (now - lastStoreWarning > 60_000) {
        lastStoreWarning = now
        registry?.logger.warn(
          `rate limit store failed; ${rateLimitFallback === 'memory' ? 'counting in this process until it answers' : rateLimitFallback === 'allow' ? 'requests are allowed uncounted' : 'requests are refused (503)'}`,
          { err: error },
        )
      }
    }

    /** One limit's verdict for this request, once its name, budget and cost are known. */
    const decide = (
      limit: ResolvedRateLimit,
      key: string,
      max: number,
      cost: number,
    ): Verdict | null | Promise<Verdict | null> => {
      if (max === Number.POSITIVE_INFINITY) return null
      const by = byLabel(limit)
      if (limit.concurrent) {
        const now = (inFlight.get(key) ?? 0) + 1
        if (now > max)
          return {
            max,
            used: now,
            resetAt: 0,
            retryAt: Date.now() + 1000,
            refused: { code: 'CONCURRENCY_LIMITED', by },
          }
        inFlight.set(key, now)
        const held = holding.get(request)
        if (held) held.push({ counts: inFlight, key })
        else holding.set(request, [{ counts: inFlight, key }])
        return null
      }
      const local = () =>
        judge(
          memory.hit(key, limit.windowMs, limit.sliding, cost),
          max,
          limit.windowMs,
          limit.sliding,
          by,
        )
      if (!counter) return local()
      return cacheHit(counter, key, limit.windowMs, limit.sliding, cost).then(
        (hit) => judge(hit, max, limit.windowMs, limit.sliding && !!counter.count, by),
        (error): Verdict | null => {
          storeFailed(error)
          if (rateLimitFallback === 'memory') return local()
          if (rateLimitFallback === 'allow') return null
          return {
            max,
            used: 0,
            resetAt: 0,
            retryAt: Date.now() + 5000,
            refused: { code: 'RATE_LIMIT_UNAVAILABLE', by },
          }
        },
      )
    }

    // in order, and a refused request stops there: the limits after it do not count it, so a
    // client refused by its own budget does not use up its tenant's
    const verdicts: (Verdict | null)[] = []
    const next = (i: number): void | Promise<void> => {
      for (; i < plan.length; i++) {
        const { limit, prefix } = plan[i] as Plan[number]
        const subject = subjectOf(limit, ask)
        const max = countOf(limit.max, limit.concurrent ? 'concurrent' : 'max', ask)
        const cost = countOf(limit.cost, 'cost', ask)
        const verdict =
          subject instanceof Promise || max instanceof Promise || cost instanceof Promise
            ? Promise.all([subject, max, cost]).then(([who, m, c]) =>
                who === null ? null : decide(limit, prefix + who, m, c),
              )
            : subject === null
              ? null
              : decide(limit, prefix + subject, max, cost)
        if (verdict instanceof Promise) {
          const at = i
          return verdict.then((v) => {
            verdicts.push(v)
            if (v?.refused) return apply(verdicts, set, registry, route)
            return next(at + 1)
          })
        }
        verdicts.push(verdict)
        if (verdict?.refused) break
      }
      return apply(verdicts, set, registry, route)
    }
    return next(0)
  }
  checkers.set(app, check)

  // the in-flight places a request holds are given back once its response is sent. Routes with a
  // cap of their own give them back through their own hook (the macro's); a global hook is added
  // only when the app's own limits cap requests in flight, so other apps do not pay for it
  if (fallback?.some((l) => l.concurrent)) app.onAfterResponse({ as: 'global' }, releaseHook)
  return app.onTransform({ as: 'global' }, (ctx) => {
    const { request, route, set, server } = ctx as unknown as {
      request: Request
      route: string
      set: Headers
      server: Server
    }
    // read by name, not `ctx.body`: Elysia reads hook sources to decide which routes parse a body
    return check(request, route, server, set, (ctx as unknown as Record<string, unknown>)[BODY])
  }) as unknown as App
}

const BODY = 'body'

const MESSAGES = {
  RATE_LIMITED: 'Too many requests, try again later',
  CONCURRENCY_LIMITED: 'Too many requests at once, wait for one to finish',
  RATE_LIMIT_UNAVAILABLE: 'The rate limit cannot be checked right now, try again shortly',
} as const

/**
 * Writes the `RateLimit-*` headers of the window limit closest to its end (the fewest requests
 * left) and refuses the request when a limit refused it, with `Retry-After`.
 */
function apply(
  verdicts: (Verdict | null)[],
  set: Headers,
  registry: Registry | undefined,
  route: string | null,
): void {
  let shown: Verdict | undefined
  let remaining = Number.POSITIVE_INFINITY
  let refused: Verdict | undefined
  for (const v of verdicts) {
    if (!v) continue
    if (v.refused) refused = v
    if (!v.resetAt) continue // a cap on requests in flight has no window to report
    const left = Math.max(0, v.max - Math.ceil(v.used))
    if (left < remaining) {
      remaining = left
      shown = v
    }
  }
  if (shown) {
    set.headers['ratelimit-limit'] = String(shown.max)
    set.headers['ratelimit-remaining'] = String(remaining)
    set.headers['ratelimit-reset'] = seconds(shown.resetAt)
  }
  if (!refused?.refused) return
  const { code, by } = refused.refused
  if (registry) {
    const labels = labelsText([
      ['route', route ?? '(no route)'],
      ['limit', code === 'CONCURRENCY_LIMITED' ? 'concurrent' : by],
    ])
    const counts = figuresOf(registry).refused
    counts.set(labels, (counts.get(labels) ?? 0) + 1)
  }
  set.headers['retry-after'] = seconds(refused.retryAt)
  throw new HttpException(MESSAGES[code], code === 'RATE_LIMIT_UNAVAILABLE' ? 503 : 429, { code })
}
