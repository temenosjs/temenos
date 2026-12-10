import { TemenosConfigError } from '../errors/config-error'
import { LEVELS } from '../logger/logger'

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
  /** Lowest level written. Default `'info'` (`'silent'` when `NODE_ENV` is `test`). */
  level?: 'debug' | 'info' | 'warn' | 'error' | 'silent'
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
}

/** Options of `createApp()`. */
export interface CreateAppOptions {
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
}

/** The options after defaults and validation. */
export interface AppConfig {
  readonly timezone: string
  readonly docs: Readonly<DocsOptions & { path: string; enabled: boolean }>
  readonly logger: Readonly<{
    level: NonNullable<LoggerOptions['level']>
    redact: readonly string[]
  }>
  readonly security: Readonly<{
    /** Allowed CORS origins, normalised; `undefined` when CORS is not configured. */
    cors: Readonly<{ origins: readonly string[]; credentials: boolean }> | undefined
    /** `undefined` when the check is turned off for the app. */
    csrf: Readonly<{ origins: readonly string[] }> | undefined
    /** Final header set, names lowercased. */
    headers: Readonly<Record<string, string>>
  }>
}

const DEFAULT_CONFIG: AppConfig = {
  timezone: 'UTC',
  docs: { path: '/docs', enabled: true },
  logger: { level: 'info', redact: [] },
  security: { cors: undefined, csrf: { origins: [] }, headers: {} },
}

const DAY = 86_400

/** The headers sent unless the app changes them. HSTS only where the API is served over HTTPS. */
function defaultHeaders(production: boolean): Record<string, string> {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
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
  return { cors: resolvedCors, csrf, headers }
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
  const level =
    options.logger?.level ??
    (process.env.NODE_ENV === 'test' ? 'silent' : DEFAULT_CONFIG.logger.level)
  if (!LEVELS.includes(level)) {
    throw new TemenosConfigError(
      `createApp({ logger: { level: '${level}' } }): '${level}' is not a log level. Use 'debug', 'info', 'warn', 'error' or 'silent'.`,
    )
  }
  const redact = options.logger?.redact ?? []
  if (redact.some((entry) => typeof entry !== 'string' || entry === '')) {
    throw new TemenosConfigError(
      "createApp({ logger: { redact } }): every entry must be a non-empty string such as 'password' or 'payment.card.number'.",
    )
  }
  return { timezone, docs, logger: { level, redact }, security: resolveSecurity(options.security) }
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
