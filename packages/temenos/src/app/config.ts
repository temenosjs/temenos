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

/** `security.rateLimit` of `createApp()`, and the `rateLimit` route option. */
export interface RateLimitOptions {
  /** Requests allowed per window. */
  max: number
  /** Window length: seconds, or `'30s'`, `'1m'`, `'1h'`. */
  per: Duration
  /**
   * Who is counted: `'ip'` (default) or `'user'` (the logged-in user, falling back to the address
   * for a visitor).
   */
  by?: 'ip' | 'user'
}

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
   * turns it off. A route's own `rateLimit` option replaces it for that route.
   */
  rateLimit?: false | RateLimitOptions
  /**
   * Where the client address comes from. `false` (default): the connection, and `X-Forwarded-For`
   * is ignored, so a client cannot fake its address. `true` or `1`: one proxy sits in front, so the
   * last `X-Forwarded-For` entry (the one that proxy wrote) is the client. A larger number: that
   * many proxies in a row.
   */
  trustProxy?: boolean | number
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
  }>
  /** Bytes. */
  readonly bodyLimit: number
  readonly storage: Readonly<{ scan: StorageOptions['scan'] }>
  /** Each route is `undefined` when turned off. */
  readonly ops: Readonly<{
    health: Readonly<{ path: string; token: string | undefined }> | undefined
    ready: Readonly<{ path: string; token: string | undefined }> | undefined
    metrics: Readonly<{ path: string; token: string | undefined }> | undefined
  }>
  readonly security: Readonly<{
    /** Allowed CORS origins, normalised; `undefined` when CORS is not configured. */
    cors: Readonly<{ origins: readonly string[]; credentials: boolean }> | undefined
    /** `undefined` when the check is turned off for the app. */
    csrf: Readonly<{ origins: readonly string[] }> | undefined
    /** Final header set, names lowercased. */
    headers: Readonly<Record<string, string>>
    /** `undefined` when the global limit is turned off. */
    rateLimit: Readonly<{ max: number; windowMs: number; by: 'ip' | 'user' }> | undefined
    /** How many proxies to trust; `0` trusts none. */
    trustProxy: number
  }>
  /** `name` is `undefined` for an app that is not one of a system's services. */
  readonly service: Readonly<{
    name: string | undefined
    concurrency: number
    /** Bytes. */
    maxMessageSize: number
  }>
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
  },
  bodyLimit: 1024 ** 2,
  storage: { scan: undefined },
  ops: {
    health: { path: '/health', token: undefined },
    ready: { path: '/ready', token: undefined },
    metrics: undefined,
  },
  security: {
    cors: undefined,
    csrf: { origins: [] },
    headers: {},
    rateLimit: { max: 300, windowMs: 60_000, by: 'ip' },
    trustProxy: 0,
  },
  service: { name: undefined, concurrency: 5, maxMessageSize: 1024 ** 2 },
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

/** Checks a rate limit and returns it in milliseconds. `where` names the option for the message. */
export function resolveRateLimit(
  options: RateLimitOptions,
  where: string,
): { max: number; windowMs: number; by: 'ip' | 'user' } {
  if (!Number.isInteger(options.max) || options.max < 1) {
    throw new TemenosConfigError(
      `${where}: max must be a whole number of requests, 1 or more, got ${String(options.max)}.`,
    )
  }
  const windowMs = toMilliseconds(options.per, `${where} per`)
  if (windowMs < 1) {
    throw new TemenosConfigError(`${where}: per must be longer than zero, such as '1m'.`)
  }
  const by = options.by ?? 'ip'
  if (by !== 'ip' && by !== 'user') {
    throw new TemenosConfigError(`${where}: by must be 'ip' or 'user', got '${String(by)}'.`)
  }
  return { max: options.max, windowMs, by }
}

function resolveTrustProxy(value: boolean | number | undefined): number {
  if (value === undefined || value === false) return 0
  if (value === true) return 1
  if (!Number.isInteger(value) || value < 0) {
    throw new TemenosConfigError(
      `createApp({ security: { trustProxy: ${value} } }): use true, false, or the number of proxies in front of the app (a whole number, 0 or more).`,
    )
  }
  return value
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
        ? resolveRateLimit(options.rateLimit, 'createApp({ security: { rateLimit } })')
        : DEFAULT_CONFIG.security.rateLimit
  return {
    cors: resolvedCors,
    csrf,
    headers,
    rateLimit,
    trustProxy: resolveTrustProxy(options?.trustProxy),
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

function resolveOps(options: OperationsOptions | undefined): AppConfig['ops'] {
  const one = (
    name: 'health' | 'ready' | 'metrics',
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
    const token =
      own.token ?? (name === 'metrics' ? process.env.METRICS_TOKEN || undefined : undefined)
    if (own.token !== undefined && (typeof own.token !== 'string' || own.token.length < 8)) {
      throw new TemenosConfigError(
        `createApp({ ops: { ${name}: { token } } }): the token must be a string of at least 8 characters (use a long random one from the environment).`,
      )
    }
    return { path, token }
  }
  const resolved = {
    health: one('health', options?.health, true),
    ready: one('ready', options?.ready, true),
    metrics: one('metrics', options?.metrics, false),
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
  return { level, levels, format, redact, requests }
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
  }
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
