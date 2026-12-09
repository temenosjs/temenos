import { TemenosConfigError } from '../errors/config-error'

/** `docs` settings of `createApp()`. */
export interface DocsOptions {
  /** Title shown in the API reference. */
  title?: string
  /** API version shown in the API reference. */
  version?: string
  /** Where the API reference is served. Default `'/docs'`. */
  path?: string
  /** Turn the API reference on or off. */
  enabled?: boolean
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
}

/** The options after defaults and validation. */
export interface AppConfig {
  readonly timezone: string
  readonly docs: Readonly<DocsOptions & { path: string }>
}

const DEFAULT_CONFIG: AppConfig = { timezone: 'UTC', docs: { path: '/docs' } }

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
  const docs = { ...options.docs, path: options.docs?.path ?? DEFAULT_CONFIG.docs.path }
  assertDocsPath(docs.path)
  return { timezone, docs }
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
