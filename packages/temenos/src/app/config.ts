import type { AuthUser } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import type { I18nOptions } from '../i18n'
import { LEVELS, type LogLevelSetting } from '../logger/logger'
import { assertServiceName } from '../services/names'
import { type Size, toBytes } from '../size'
import type { TenantResolver } from '../tenant'

/** `docs` settings of `createApp()`. */
export interface DocsOptions {
  /** Title shown in the API reference. */
  title?: string
  /** API version shown in the API reference. */
  version?: string
  /** Where the API reference is served. Default `'/docs'`. */
  path?: string
  /** Turn the API reference on or off. Default: on, except when `NODE_ENV` is `production`. */
  enabled?: boolean
}

/** `logger` settings of `createApp()`. */
export interface LoggerOptions {
  /**
   * Lowest level written. Default: the `LOG_LEVEL` environment variable, else `'info'` (`'silent'`
   * when `NODE_ENV` is `test`). Change it while the app runs with `setLogLevel(app, level)`.
   */
  level?: 'debug' | 'info' | 'warn' | 'error' | 'silent'
  /**
   * Levels for parts of the app, by the name on their lines: a plugin (`redis`), a job
   * (`send-reminders`) or a module logger (`logger.child({ module: 'loans' })`). Parts without an
   * entry follow `level`.
   *
   * @example
   * createApp({ logger: { level: 'warn', levels: { loans: 'debug', redis: 'info' } } })
   */
  levels?: Record<string, 'debug' | 'info' | 'warn' | 'error' | 'silent'>
  /**
   * `'json'`: one JSON object per line, for log collectors. `'pretty'`: one readable, coloured line
   * per entry (`12:04:05.123 INFO  GET /books/12 200 3.42ms`) with error stacks below it, for a
   * terminal. Default: the `LOG_FORMAT` environment variable, else `'pretty'` when standard output
   * is a terminal and `NODE_ENV` is not `production`, else `'json'`.
   */
  format?: 'json' | 'pretty'
  /**
   * The line written for each request (method, path, route, status, duration, request id, user).
   * `false` turns it off. Failed requests (status 400 and up) and slow ones are always written;
   * `sampleRate` keeps only a share of the others, for very busy services.
   */
  requests?:
    | boolean
    | {
        /** Share of successful requests to log, 0 to 1. Default 1 (all). */
        sampleRate?: number
        /**
         * Requests that take longer than this many milliseconds are written at `warn` with
         * `slow: true`, and never dropped by `sampleRate`. Default: no limit.
         */
        slowMs?: number
      }
  /**
   * Warnings about database queries, for the clients a database plugin watches (and your own, with
   * `queryStarted()`). Values are never logged. `false` turns both off.
   */
  queries?:
    | false
    | {
        /** Log a query that takes longer than this many milliseconds. Default 500; `false`: never. */
        slowMs?: number | false
        /**
         * Log when one request runs the same query this many times or more (N+1: one query per row
         * of a list). Default 10; `false`: never.
         */
        repeated?: number | false
      }
  /**
   * Log when JavaScript blocked the event loop for this many milliseconds or longer, so no other
   * request could be answered, and name the requests or jobs that ran. Default 200; `false`: never.
   * Watched while the app listens.
   */
  blockedMs?: number | false
  /**
   * Extra things to hide in logs. `'password'` hides that key at any depth; a dotted path such as
   * `'payment.card.number'` (`*` for any key) hides exactly that path. Fields marked `pii` or
   * `secret` in your schemas, and values of `secret` environment variables, are always hidden.
   */
  redact?: string[]
}

/** `security.cors` of `createApp()`. */
export interface CorsOptions {
  /**
   * Browser origins allowed to call the API, such as `'https://app.example.com'` (no path). Pass
   * `env.CORS_ORIGINS`. `'*'` allows any origin. Without `cors` no CORS headers are sent at all.
   */
  origins: readonly string[]
  /** Let browsers send cookies. In production this cannot be combined with `'*'`. */
  credentials?: boolean
}

/** `security.csrf` of `createApp()`. */
export interface CsrfOptions {
  /** Origins allowed to make state-changing requests. Default: the `cors` origins. */
  origins?: readonly string[]
}

/**
 * What a rate limit's `max` and `by` functions are told about the request. They run before the body
 * is validated, so `body` is whatever the client sent.
 */
export interface RateLimitRequest {
  request: Request
  /**
   * The parsed body, not yet validated: check its shape before using it. `undefined` when the
   * route declares no `body`.
   */
  body: unknown
  /** The client's address, following `trustProxy`. */
  ip: string
  /** The logged-in user, or `null`. */
  user: AuthUser | null
  /** The request's tenant (`createApp({ tenant })`), or `null`. */
  tenant: string | null
  /** The API key the request was made with (`@temenosjs/api-keys`), or `null`. */
  apiKey: RateLimitApiKey | null
}

/** The API key a request was made with, as rate limits see it. */
export interface RateLimitApiKey {
  /** The key record's `id`, or `null` when the record has none. */
  id: string | null
  /** The prefix the key matched, such as `sk_live`. */
  prefix: string
  /** The record's `data`, where a key's own budget can live. */
  data: unknown
}

/** Who a rate limit counts. Anyone the chosen kind does not apply to is counted by address. */
export type RateLimitBy =
  | 'ip'
  | 'user'
  | 'apiKey'
  | 'tenant'
  | ((request: RateLimitRequest) => string | null | undefined | Promise<string | null | undefined>)

/** `security.rateLimit` of `createApp()`, and the `rateLimit` route option. */
export interface RateLimitOptions {
  /**
   * Requests allowed per window. A function decides it per request, for budgets that depend on the
   * plan of a tenant or an API key; `Infinity` means no limit for that request.
   */
  max: number | ((request: RateLimitRequest) => number | Promise<number>)
  /** Window length: seconds, or `'30s'`, `'1m'`, `'1h'`. */
  per: Duration
  /**
   * Who is counted. `'ip'` (default): the client's address. `'user'`: the logged-in user.
   * `'apiKey'`: the API key the request was made with. `'tenant'`: the request's tenant. Anyone
   * without one (a visitor, a request with no key or tenant) is counted by address.
   *
   * A function returns the name to count under, such as the email a login is for. It returns
   * `null` or `undefined` to leave the request out of this limit.
   */
  by?: RateLimitBy
  /**
   * `'fixed'` (default): counts reset when each window ends, so a client can send `max` just before
   * the end and `max` again just after. `'sliding'`: the previous window still counts in proportion
   * to how much of it is inside the last `per`, which smooths that out. Across instances it needs a
   * cache provider that can read a counter (`@temenosjs/redis`, `@temenosjs/memcached`).
   */
  algorithm?: 'fixed' | 'sliding'
  /**
   * How many units of the budget this request uses. Default 1. A function decides it per request,
   * such as more for a large export or an AI call.
   */
  cost?: number | ((request: RateLimitRequest) => number | Promise<number>)
  /**
   * App budgets only: also count requests to routes that have their own `rateLimit`, which
   * otherwise replaces the app's budgets. Use it for a tenant's or a key's quota, so a route with
   * a budget of its own does not escape it. `rateLimit: false` on a route still exempts it.
   */
  always?: boolean
}

/**
 * A cap on requests in flight at once, in place of a budget per window: a client over it gets
 * `429 CONCURRENCY_LIMITED` until one of its requests finishes. Counted in this process: each
 * instance of the app allows `concurrent`.
 */
export interface ConcurrencyLimitOptions {
  /** Requests in flight at once. A function decides it per request; `Infinity` means no cap. */
  concurrent: number | ((request: RateLimitRequest) => number | Promise<number>)
  /** Who is counted, as for a rate limit. Default `'ip'`. */
  by?: RateLimitBy
  /** App limits only: also on routes with their own `rateLimit` (see `RateLimitOptions.always`). */
  always?: boolean
}

/** One limit in a `rateLimit` setting: a budget per window, or a cap on requests in flight. */
export type RateLimitEntry = RateLimitOptions | ConcurrencyLimitOptions

/** One limit, or several that all apply: a request over any of them is refused. */
export type RateLimitSetting = RateLimitEntry | readonly RateLimitEntry[]

/** What a scan hook is told about the file. */
export interface ScanInfo {
  /** The type found from the bytes. */
  contentType: string
  size: number
}

/** One of the operations routes: where it is served and who may call it. */
export interface OpsRouteOptions {
  /** Default `'/health'`, `'/ready'`, `'/metrics'`. Starts with `/`, no trailing `/`. */
  path?: string
  /**
   * Callers must send `Authorization: Bearer <token>`. For `metrics` the default is the
   * `METRICS_TOKEN` environment variable; the other two are open unless a token is given.
   */
  token?: string
}

/** `ops` of `createApp()`: the routes a load balancer, an orchestrator and a monitor call. */
export interface OperationsOptions {
  /** Answers 200 while the process runs. On by default; `false` turns it off. */
  health?: false | OpsRouteOptions
  /** Answers 200 when the plugins' health checks pass, 503 when one fails or shutdown began. On by default. */
  ready?: false | OpsRouteOptions
  /** Prometheus metrics. Off by default: `true` or options turn it on. Set a token in production. */
  metrics?: boolean | OpsRouteOptions
  /**
   * What fills the memory, to find a leak: `GET /heap` counts the live objects by type, and
   * `GET /heap/snapshot` downloads a heap snapshot for Chrome's DevTools, which stops the app for
   * seconds and holds everything in memory, secrets and personal data included. Off by default. It
   * always needs a token of at least 32 characters: `token`, or the `HEAP_TOKEN` environment variable.
   */
  heap?: boolean | OpsRouteOptions
}

/** `storage` settings of `createApp()`. */
export interface StorageOptions {
  /**
   * Runs on every file `storage.put` is about to keep (after the type and size checks, after
   * metadata stripping, before encryption): connect an antivirus here. Return `false` or throw to
   * reject the file with `422 FILE_REJECTED`; nothing is stored. Slow scanners delay the upload.
   */
  scan?: (file: Blob, info: ScanInfo) => unknown
}

/** `security` settings of `createApp()`. */
export interface SecurityOptions {
  /** Which browser origins may call the API. Default: none (same-origin only). */
  cors?: CorsOptions
  /**
   * Origin check on state-changing requests carrying a cookie, on when the auth provider keeps the
   * session in a cookie. `false` turns it off for the whole app; a route turns it off with `csrf: false`.
   */
  csrf?: false | CsrfOptions
  /**
   * Response headers added to every response. Give a name to override it, `false` as its value to
   * drop it, or `false` instead of the object to send none of them.
   */
  headers?: false | Record<string, string | false>
  /**
   * Default request budget for every route. Default `{ max: 300, per: '1m', by: 'ip' }`; `false`
   * turns it off. A list sets several budgets that all apply, such as one per address and one per
   * tenant. A route's own `rateLimit` option replaces it for that route.
   */
  rateLimit?: false | RateLimitSetting
  /**
   * Where the client address comes from. `false` (default): the connection, and `X-Forwarded-For`
   * is ignored, so a client cannot fake its address. `true` or `1`: one proxy sits in front, so the
   * last `X-Forwarded-For` entry (the one that proxy wrote) is the client. A larger number: that
   * many proxies in a row. When not given, the `TRUST_PROXY` environment variable is read
   * (`true`, `false` or a number), so a deployment can set it.
   */
  trustProxy?: boolean | number
  /**
   * What the rate limit does when the shared cache (Redis) fails. `'memory'` (default): counts in
   * this process until the cache answers again, so each instance still holds the full budget.
   * `'allow'`: lets requests through uncounted. `'refuse'`: answers `503` with `Retry-After`.
   */
  rateLimitFallback?: 'memory' | 'allow' | 'refuse'
}

/** Options of `createApp()`. */
export interface CreateAppOptions {
  /**
   * Translated error messages. The language is chosen from `Accept-Language` (or your `resolve`),
   * and the error's `message` is looked up by its `code`. See `I18nOptions`.
   */
  i18n?: I18nOptions

  /**
   * Finds the tenant of each request, for apps that serve several customers from one database
   * (`tenantFromHeader()`, `tenantFromSubdomain()`, `tenantFromUser()`, or your own function).
   * `currentTenant()` then answers it, and a database plugin given `tenant` isolates their data.
   */
  tenant?: TenantResolver
  /**
   * IANA timezone of the business, for `temenos/time` and cron schedules.
   * Default `'UTC'`.
   *
   * @example 'Asia/Kolkata'
   */
  timezone?: string
  /** API reference settings. */
  docs?: DocsOptions
  /** Log level and redaction. */
  logger?: LoggerOptions
  /** CORS, CSRF and security headers. */
  security?: SecurityOptions
  /**
   * The largest request body a route accepts: bytes, or `'512kb'`, `'1mb'`. Default `'1mb'`. A route
   * can set its own with the `bodyLimit` route option (an upload route usually does). Over the limit
   * the answer is `413`.
   */
  bodyLimit?: Size
  /** File storage settings. */
  storage?: StorageOptions
  /** The `/health`, `/ready` and `/metrics` routes. */
  ops?: OperationsOptions
  /**
   * This app's identity in a system of several services: its `name` goes in the tokens of the
   * calls it makes with `service()`, and calls to it must carry a token made for that name.
   * Default: the `SERVICE_NAME` environment variable (`tmn dev --all` sets it).
   */
  service?: ServiceIdentity
  /** The outbox table of the database plugin: events and jobs written inside `transaction()`. */
  outbox?: OutboxOptions
}

/** `outbox` of `createApp()`. */
export interface OutboxOptions {
  /**
   * How long a delivered row stays in the outbox table before it is deleted; `false` keeps every
   * row. Default `'7d'`. Rows not delivered yet and dead letters (`failed_at`) are never deleted.
   *
   * @example '1d'
   */
  keep?: Duration | false
}

/** `service` of `createApp()`. */
export interface ServiceIdentity {
  /** The service's name, as in `temenos.workspace.ts`: `'loans'`. */
  name: string
  /**
   * The most messages from the broker (events and commands) one instance handles at once, across
   * all of them. Each holds a database connection while it runs, so the default, 5, leaves most of
   * a default pool (10) to requests. Raise it with the pool, or for handlers that mostly wait on
   * other services.
   */
  concurrency?: number
  /**
   * The largest message this service publishes to the broker (an event or command, with its
   * headers): bytes or `'512kb'`. Default `'1mb'`, the default limit of most brokers. `emit` and
   * `send` of a larger one throw at once, instead of a message the broker refuses on every retry.
   * Keep messages small: send ids and let consumers read the rest (ADR-130).
   */
  maxMessageSize?: Size
}

/** The options after defaults and validation. */
export interface AppConfig {
  readonly timezone: string
  readonly docs: Readonly<DocsOptions & { path: string; enabled: boolean }>
  readonly logger: Readonly<{
    level: NonNullable<LoggerOptions['level']>
    levels: Readonly<Record<string, NonNullable<LoggerOptions['level']>>>
    format: 'json' | 'pretty'
    redact: readonly string[]
    /** `undefined` when request lines are turned off. */
    requests: Readonly<{ sampleRate: number; slowMs: number | undefined }> | undefined
    /** `undefined` when turned off, as a whole or one of the two. */
    queries: Readonly<{ slowMs: number | undefined; repeated: number | undefined }> | undefined
    blockedMs: number | undefined
  }>
  /** Bytes. */
  readonly bodyLimit: number
  readonly storage: Readonly<{ scan: StorageOptions['scan'] }>
  /** Each route is `undefined` when turned off. */
  readonly ops: Readonly<{
    health: Readonly<{ path: string; token: string | undefined }> | undefined
    ready: Readonly<{ path: string; token: string | undefined }> | undefined
    metrics: Readonly<{ path: string; token: string | undefined }> | undefined
    heap: Readonly<{ path: string; token: string }> | undefined
  }>
  readonly security: Readonly<{
    /** Allowed CORS origins, normalised; `undefined` when CORS is not configured. */
    cors: Readonly<{ origins: readonly string[]; credentials: boolean }> | undefined
    /** `undefined` when the check is turned off for the app. */
    csrf: Readonly<{ origins: readonly string[] }> | undefined
    /** Final header set, names lowercased. */
    headers: Readonly<Record<string, string>>
    /** `undefined` when the global limit is turned off. */
    rateLimit: readonly ResolvedRateLimit[] | undefined
    /** How many proxies to trust; `0` trusts none. */
    trustProxy: number
    rateLimitFallback: 'memory' | 'allow' | 'refuse'
  }>
  /** `name` is `undefined` for an app that is not one of a system's services. */
  readonly service: Readonly<{
    name: string | undefined
    concurrency: number
    /** Bytes. */
    maxMessageSize: number
  }>
  /** `keepMs` is `undefined` when delivered rows are kept for good. */
  readonly outbox: Readonly<{ keepMs: number | undefined }>
}

const DEFAULT_CONFIG: AppConfig = {
  timezone: 'UTC',
  docs: { path: '/docs', enabled: true },
  logger: {
    level: 'info',
    levels: {},
    format: 'json',
    redact: [],
    requests: { sampleRate: 1, slowMs: undefined },
    queries: { slowMs: 500, repeated: 10 },
    blockedMs: 200,
  },
  bodyLimit: 1024 ** 2,
  storage: { scan: undefined },
  ops: {
    health: { path: '/health', token: undefined },
    ready: { path: '/ready', token: undefined },
    metrics: undefined,
    heap: undefined,
  },
  security: {
    cors: undefined,
    csrf: { origins: [] },
    headers: {},
    rateLimit: [
      {
        max: 300,
        windowMs: 60_000,
        by: 'ip',
        sliding: false,
        cost: 1,
        always: false,
        concurrent: false,
      },
    ],
    trustProxy: 0,
    rateLimitFallback: 'memory',
  },
  service: { name: undefined, concurrency: 5, maxMessageSize: 1024 ** 2 },
  outbox: { keepMs: 7 * 86_400_000 },
}

const DAY = 86_400

/**
 * The headers sent unless the app changes them (ADR-040, ADR-151). HSTS only where the API is
 * served over HTTPS. `cross-origin-resource-policy` does not touch `fetch()` from an allowed CORS
 * origin; it stops other sites embedding a response (`<img>`, `<script>`), which `/_storage` allows.
 */
function defaultHeaders(production: boolean): Record<string, string> {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'origin-agent-cluster': '?1',
    'x-dns-prefetch-control': 'off',
    'x-permitted-cross-domain-policies': 'none',
    'x-xss-protection': '0',
    ...(production && { 'strict-transport-security': `max-age=${365 * DAY}; includeSubDomains` }),
  }
}

/** `'https://a.com/'` → `'https://a.com'`; anything that is not just an origin is a config error. */
function normaliseOrigin(value: unknown, where: string): string {
  if (value === '*') return value
  try {
    if (typeof value !== 'string') throw new Error('not a string')
    const url = new URL(value)
    if (url.origin === 'null' || url.pathname !== '/' || url.search || url.hash)
      throw new Error('path')
    return url.origin
  } catch {
    throw new TemenosConfigError(
      `createApp({ security: { ${where} } }): '${String(value)}' is not an origin. ` +
        "Use the scheme, host and optional port only, such as 'https://app.example.com'.",
    )
  }
}

/** A limit as `rate-limit.ts` applies it. `windowMs` is `0` for a cap on requests in flight. */
export interface ResolvedRateLimit {
  /** The window's budget, or the cap on requests in flight. */
  max: RateLimitOptions['max']
  windowMs: number
  by: RateLimitBy
  sliding: boolean
  cost: RateLimitOptions['cost'] & {}
  always: boolean
  concurrent: boolean
}

const BY = ['ip', 'user', 'apiKey', 'tenant']

function checkCount(value: unknown, name: string, where: string, least: number): void {
  if (typeof value === 'function') return
  if ((Number.isInteger(value) && (value as number) >= least) || value === Number.POSITIVE_INFINITY)
    return
  throw new TemenosConfigError(
    `${where}: ${name} must be a whole number, ${least} or more, got ${String(value)}.`,
  )
}

/** Checks a limit and returns it in milliseconds. `where` names the option for the message. */
export function resolveRateLimit(options: RateLimitEntry, where: string): ResolvedRateLimit {
  const by = options.by ?? 'ip'
  if (typeof by !== 'function' && !BY.includes(by)) {
    throw new TemenosConfigError(
      `${where}: by must be 'ip', 'user', 'apiKey', 'tenant' or a function, got '${String(by)}'.`,
    )
  }
  const always = options.always === true
  if ('concurrent' in options) {
    if ('max' in options || 'per' in options) {
      throw new TemenosConfigError(
        `${where}: a limit is either { max, per } (requests per window) or { concurrent } (requests in flight), not both.`,
      )
    }
    checkCount(options.concurrent, 'concurrent', where, 1)
    return {
      max: options.concurrent,
      windowMs: 0,
      by,
      sliding: false,
      cost: 1,
      always,
      concurrent: true,
    }
  }
  checkCount(options.max, 'max (requests)', where, 1)
  const windowMs = toMilliseconds(options.per, `${where} per`)
  if (windowMs < 1) {
    throw new TemenosConfigError(`${where}: per must be longer than zero, such as '1m'.`)
  }
  const algorithm = options.algorithm ?? 'fixed'
  if (algorithm !== 'fixed' && algorithm !== 'sliding') {
    throw new TemenosConfigError(
      `${where}: algorithm must be 'fixed' or 'sliding', got '${String(algorithm)}'.`,
    )
  }
  const cost = options.cost ?? 1
  checkCount(cost, 'cost', where, 0)
  if (cost === Number.POSITIVE_INFINITY) {
    throw new TemenosConfigError(`${where}: cost must be a whole number, got Infinity.`)
  }
  return {
    max: options.max,
    windowMs,
    by,
    sliding: algorithm === 'sliding',
    cost,
    always,
    concurrent: false,
  }
}

/** `resolveRateLimit` for one limit or a list of them. `route` refuses `always`, an app option. */
export function resolveRateLimits(
  setting: RateLimitSetting,
  where: string,
  route = false,
): ResolvedRateLimit[] {
  const list: readonly RateLimitEntry[] = Array.isArray(setting)
    ? setting
    : [setting as RateLimitEntry]
  if (list.length === 0) {
    throw new TemenosConfigError(
      `${where}: the list of limits is empty. Use false to turn rate limiting off.`,
    )
  }
  return list.map((options, i) => {
    const at = list.length > 1 ? `${where} [${i}]` : where
    if (route && options.always) {
      throw new TemenosConfigError(
        `${at}: always is for the app's limits (createApp({ security: { rateLimit } })): a route's own limits always apply to it.`,
      )
    }
    return resolveRateLimit(options, at)
  })
}

/** `trustProxy`, or the `TRUST_PROXY` environment variable when it is not given. */
function resolveTrustProxy(value: boolean | number | undefined): number {
  if (value === undefined) {
    const env = process.env.TRUST_PROXY?.trim().toLowerCase()
    if (!env || env === 'false' || env === '0') return 0
    if (env === 'true') return 1
    const count = Number(env)
    if (!Number.isInteger(count) || count < 0) {
      throw new TemenosConfigError(
        `TRUST_PROXY='${process.env.TRUST_PROXY}': use true, false, or the number of proxies in front of the app (a whole number, 0 or more).`,
      )
    }
    return count
  }
  if (value === false) return 0
  if (value === true) return 1
  if (!Number.isInteger(value) || value < 0) {
    throw new TemenosConfigError(
      `createApp({ security: { trustProxy: ${value} } }): use true, false, or the number of proxies in front of the app (a whole number, 0 or more).`,
    )
  }
  return value
}

function resolveFallback(value: unknown): 'memory' | 'allow' | 'refuse' {
  if (value === undefined) return 'memory'
  if (value === 'memory' || value === 'allow' || value === 'refuse') return value
  throw new TemenosConfigError(
    `createApp({ security: { rateLimitFallback } }): use 'memory', 'allow' or 'refuse', got '${String(value)}'.`,
  )
}

function resolveSecurity(options: SecurityOptions | undefined): AppConfig['security'] {
  const production = process.env.NODE_ENV === 'production'
  const cors = options?.cors
  let resolvedCors: AppConfig['security']['cors']
  if (cors) {
    const origins = cors.origins.map((o) => normaliseOrigin(o, 'cors: { origins }'))
    const credentials = cors.credentials === true
    if (production && credentials && origins.includes('*')) {
      throw new TemenosConfigError(
        "createApp({ security: { cors } }): origins contains '*' together with credentials: true, " +
          'which would let any website act as a logged-in user. In production, list the origins ' +
          "(for example CORS_ORIGINS='https://app.example.com'), or drop credentials.",
      )
    }
    resolvedCors = { origins, credentials }
  }
  let csrf: AppConfig['security']['csrf']
  if (options?.csrf !== false) {
    const own = options?.csrf?.origins
    if (own?.includes('*')) {
      throw new TemenosConfigError(
        "createApp({ security: { csrf: { origins } } }): '*' would allow every origin, which is no check at all. Use csrf: false to turn the check off.",
      )
    }
    csrf = {
      origins: own
        ? own.map((o) => normaliseOrigin(o, 'csrf: { origins }'))
        : (resolvedCors?.origins.filter((o) => o !== '*') ?? []),
    }
  }
  const headers: Record<string, string> = {}
  if (options?.headers !== false) {
    const merged: Record<string, string | false> = { ...defaultHeaders(production) }
    for (const [name, value] of Object.entries(options?.headers ?? {})) {
      merged[name.toLowerCase()] = value
    }
    for (const [name, value] of Object.entries(merged)) if (value !== false) headers[name] = value
  }
  const rateLimit =
    options?.rateLimit === false
      ? undefined
      : options?.rateLimit
        ? resolveRateLimits(options.rateLimit, 'createApp({ security: { rateLimit } })')
        : DEFAULT_CONFIG.security.rateLimit
  return {
    cors: resolvedCors,
    csrf,
    headers,
    rateLimit,
    trustProxy: resolveTrustProxy(options?.trustProxy),
    rateLimitFallback: resolveFallback(options?.rateLimitFallback),
  }
}

function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    throw new TemenosConfigError(
      `createApp({ timezone: '${timezone}' }): '${timezone}' is not a known timezone. ` +
        "Use an IANA name such as 'Asia/Kolkata', 'Europe/Paris' or 'UTC'.",
    )
  }
}

function assertDocsPath(path: string): void {
  if (!path.startsWith('/') || (path.length > 1 && path.endsWith('/'))) {
    throw new TemenosConfigError(
      `createApp({ docs: { path: '${path}' } }): the path must start with '/' and must not end with '/'. ` +
        "For example '/docs' or '/reference'.",
    )
  }
}

/** Where an operations route takes its token from when the app gives none. */
const OPS_TOKENS: Record<string, string | undefined> = {
  metrics: 'METRICS_TOKEN',
  heap: 'HEAP_TOKEN',
}

/** The shortest token any operations route takes, from an option or from the environment. */
const OPS_TOKEN_LENGTH = 8

/** Long enough that guessing is hopeless without a limit on tries. */
const HEAP_TOKEN_LENGTH = 32

function resolveOps(options: OperationsOptions | undefined): AppConfig['ops'] {
  const one = (
    name: 'health' | 'ready' | 'metrics' | 'heap',
    value: boolean | OpsRouteOptions | undefined,
    on: boolean,
  ) => {
    if (value === false || (value === undefined && !on)) return undefined
    const own = typeof value === 'object' ? value : {}
    const path = own.path ?? `/${name}`
    if (
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      (path.length > 1 && path.endsWith('/'))
    ) {
      throw new TemenosConfigError(
        `createApp({ ops: { ${name}: { path: '${String(path)}' } } }): the path must start with '/' and must not end with '/'. For example '/${name}'.`,
      )
    }
    const variable = OPS_TOKENS[name]
    const token = own.token ?? (variable ? process.env[variable] || undefined : undefined)
    if (
      own.token !== undefined &&
      (typeof own.token !== 'string' || own.token.length < OPS_TOKEN_LENGTH)
    ) {
      throw new TemenosConfigError(
        `createApp({ ops: { ${name}: { token } } }): the token must be a string of at least ${OPS_TOKEN_LENGTH} characters (use a long random one from the environment).`,
      )
    }
    // the same floor for a token from the environment: a short one there is as easy to guess
    if (own.token === undefined && token !== undefined && token.length < OPS_TOKEN_LENGTH) {
      throw new TemenosConfigError(
        `${variable} must be at least ${OPS_TOKEN_LENGTH} characters: it is all that protects ${path}. Generate one with: openssl rand -hex 32`,
      )
    }
    return { path, token }
  }
  const heap = one('heap', options?.heap, false)
  if (heap && (heap.token === undefined || heap.token.length < HEAP_TOKEN_LENGTH)) {
    throw new TemenosConfigError(
      `createApp({ ops: { heap } }): a heap snapshot holds everything in memory, and the route is outside the rate limit, so it needs a token of at least ${HEAP_TOKEN_LENGTH} characters. Set HEAP_TOKEN (openssl rand -hex 32) or ops: { heap: { token } }.`,
    )
  }
  const resolved = {
    health: one('health', options?.health, true),
    ready: one('ready', options?.ready, true),
    metrics: one('metrics', options?.metrics, false),
    heap: heap as { path: string; token: string } | undefined,
  }
  const paths = Object.values(resolved).flatMap((r) => (r ? [r.path] : []))
  const clash = paths.find((p, i) => paths.indexOf(p) !== i)
  if (clash) {
    throw new TemenosConfigError(
      `createApp({ ops }): two operations routes share the path '${clash}'. Give each its own path.`,
    )
  }
  return resolved
}

function assertLevel(level: unknown, where: string): asserts level is LogLevelSetting {
  if (!LEVELS.includes(level as LogLevelSetting)) {
    throw new TemenosConfigError(
      `${where}: '${String(level)}' is not a log level. Use 'debug', 'info', 'warn', 'error' or 'silent'.`,
    )
  }
}

function resolveLogger(options: LoggerOptions = {}): AppConfig['logger'] {
  const env = process.env
  const fromEnv = env.LOG_LEVEL?.trim().toLowerCase() || undefined
  const level =
    options.level ??
    (env.NODE_ENV === 'test' && !fromEnv ? 'silent' : (fromEnv ?? DEFAULT_CONFIG.logger.level))
  assertLevel(
    level,
    options.level === undefined ? 'LOG_LEVEL' : `createApp({ logger: { level: '${level}' } })`,
  )
  const levels = Object.create(null) as Record<string, LogLevelSetting>
  for (const [part, partLevel] of Object.entries(options.levels ?? {})) {
    assertLevel(partLevel, `createApp({ logger: { levels: { '${part}': '${partLevel}' } } })`)
    levels[part] = partLevel
  }
  const formatEnv = env.LOG_FORMAT?.trim().toLowerCase() || undefined
  const format =
    options.format ??
    formatEnv ??
    (process.stdout.isTTY === true && env.NODE_ENV !== 'production' && env.NODE_ENV !== 'test'
      ? 'pretty'
      : 'json')
  if (format !== 'json' && format !== 'pretty') {
    throw new TemenosConfigError(
      `${options.format === undefined ? 'LOG_FORMAT' : 'createApp({ logger: { format } })'}: '${format}' is not a log format. Use 'json' or 'pretty'.`,
    )
  }
  const redact = options.redact ?? []
  if (redact.some((entry) => typeof entry !== 'string' || entry === '')) {
    throw new TemenosConfigError(
      "createApp({ logger: { redact } }): every entry must be a non-empty string such as 'password' or 'payment.card.number'.",
    )
  }
  const requested = options.requests ?? true
  let requests: AppConfig['logger']['requests']
  if (requested !== false) {
    const { sampleRate = 1, slowMs } = requested === true ? {} : requested
    if (!(typeof sampleRate === 'number' && sampleRate >= 0 && sampleRate <= 1)) {
      throw new TemenosConfigError(
        'createApp({ logger: { requests: { sampleRate } } }): a number from 0 to 1, such as 0.1 to log one successful request in ten.',
      )
    }
    if (slowMs !== undefined && !(typeof slowMs === 'number' && slowMs > 0)) {
      throw new TemenosConfigError(
        'createApp({ logger: { requests: { slowMs } } }): a number of milliseconds above 0, such as 500.',
      )
    }
    requests = { sampleRate, slowMs }
  }
  return {
    level,
    levels,
    format,
    redact,
    requests,
    queries: resolveQueries(options.queries),
    blockedMs: limitOf(
      options.blockedMs,
      DEFAULT_CONFIG.logger.blockedMs,
      50,
      'createApp({ logger: { blockedMs } }): a number of milliseconds, 50 or more, or false.',
    ),
  }
}

/** A limit that `false` turns off. */
function limitOf(
  value: number | false | undefined,
  byDefault: number | undefined,
  least: number,
  message: string,
): number | undefined {
  if (value === undefined) return byDefault
  if (value === false) return undefined
  if (typeof value !== 'number' || !(value >= least)) throw new TemenosConfigError(message)
  return value
}

function resolveQueries(options: LoggerOptions['queries']): AppConfig['logger']['queries'] {
  if (options === false) return undefined
  return {
    slowMs: limitOf(
      options?.slowMs,
      DEFAULT_CONFIG.logger.queries?.slowMs,
      1,
      'createApp({ logger: { queries: { slowMs } } }): a number of milliseconds, 1 or more, or false.',
    ),
    repeated: limitOf(
      options?.repeated,
      DEFAULT_CONFIG.logger.queries?.repeated,
      2,
      'createApp({ logger: { queries: { repeated } } }): how often one request may run a query, 2 or more, or false.',
    ),
  }
}

/** Applies defaults and validates the options. Throws `TemenosConfigError` with the fix. */
export function resolveConfig(options: CreateAppOptions = {}): AppConfig {
  const timezone = options.timezone ?? DEFAULT_CONFIG.timezone
  assertTimezone(timezone)
  const docs = {
    ...options.docs,
    path: options.docs?.path ?? DEFAULT_CONFIG.docs.path,
    enabled: options.docs?.enabled ?? process.env.NODE_ENV !== 'production',
  }
  assertDocsPath(docs.path)
  const logger = resolveLogger(options.logger)
  return {
    timezone,
    docs,
    logger,
    security: resolveSecurity(options.security),
    storage: { scan: options.storage?.scan },
    ops: resolveOps(options.ops),
    bodyLimit:
      options.bodyLimit === undefined
        ? DEFAULT_CONFIG.bodyLimit
        : toBytes(options.bodyLimit, 'createApp({ bodyLimit })'),
    service: resolveService(options.service),
    outbox: resolveOutbox(options.outbox),
  }
}

function resolveOutbox(options: OutboxOptions | undefined): AppConfig['outbox'] {
  if (options?.keep === undefined) return DEFAULT_CONFIG.outbox
  if (options.keep === false) return { keepMs: undefined }
  return { keepMs: toMilliseconds(options.keep, 'createApp({ outbox: { keep } })') }
}

function resolveService(options: ServiceIdentity | undefined): AppConfig['service'] {
  const concurrency = options?.concurrency ?? DEFAULT_CONFIG.service.concurrency
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new TemenosConfigError(
      `createApp({ service: { concurrency } }): a whole number of messages, 1 or more, got ${String(concurrency)}.`,
    )
  }
  const maxMessageSize =
    options?.maxMessageSize === undefined
      ? DEFAULT_CONFIG.service.maxMessageSize
      : toBytes(options.maxMessageSize, 'createApp({ service: { maxMessageSize } })')
  if (options !== undefined) {
    assertServiceName(options?.name, 'createApp({ service: { name } })')
    return { name: options.name, concurrency, maxMessageSize }
  }
  const name = process.env.SERVICE_NAME || undefined
  if (name !== undefined) assertServiceName(name, 'The SERVICE_NAME environment variable')
  return { name, concurrency, maxMessageSize }
}

const configs = new WeakMap<object, AppConfig>()

/** Remembers the resolved options of one app. Each app has its own; nothing is shared. */
export function setAppConfig(app: object, config: AppConfig): void {
  configs.set(app, config)
}

/** The resolved options of an app, or the defaults for an app not made by `createApp()`. */
export function getAppConfig(app: object): AppConfig {
  return configs.get(app) ?? DEFAULT_CONFIG
}
