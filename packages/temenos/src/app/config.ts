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
}

/** The options after defaults and validation. */
export interface AppConfig {
  readonly timezone: string
  readonly docs: Readonly<DocsOptions & { path: string; enabled: boolean }>
  readonly logger: Readonly<{
    level: NonNullable<LoggerOptions['level']>
    redact: readonly string[]
  }>
}

const DEFAULT_CONFIG: AppConfig = {
  timezone: 'UTC',
  docs: { path: '/docs', enabled: true },
  logger: { level: 'info', redact: [] },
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
  return { timezone, docs, logger: { level, redact } }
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
