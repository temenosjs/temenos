import type { RequestContext } from '../context'
import { getContext, rootContext } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { createLogger, LEVELS, type Logger, type LogLevelSetting, loggerSettingsOf } from './logger'

export {
  createLogger,
  LEVELS,
  type LogFormat,
  type Logger,
  type LogLevel,
  type LogLevelSetting,
  type LogRecord,
  type LogSink,
} from './logger'
export { registerSecretValue } from './redact'

const fallback = createLogger({ level: 'info', redact: [], flaggedKeys: () => new Set() })
/**
 * The app's logger, kept on the request's own context under a private key, so a context made by
 * `withContextOverride` finds the same logger. (A `WeakMap` here cost an entry per request on the hot
 * path.)
 */
const LOGGER = Symbol('temenos.logger')
type Bound = RequestContext & { [LOGGER]?: Logger }

/** Ties the current request to its app's logger, so `logger` in services uses the app's settings. */
export function bindLogger(context: RequestContext, logger: Logger): void {
  ;(rootContext(context) as Bound)[LOGGER] = logger
}

function current(): Logger {
  const context = getContext()
  return (context && (rootContext(context) as Bound)[LOGGER]) ?? fallback
}

/** A child created outside a request still follows the app that is running when it logs. */
function lazyChild(bindings: Record<string, unknown>): Logger {
  return {
    debug: (m, f) => current().child(bindings).debug(m, f),
    info: (m, f) => current().child(bindings).info(m, f),
    warn: (m, f) => current().child(bindings).warn(m, f),
    error: (m, f) => current().child(bindings).error(m, f),
    child: (more) => lazyChild({ ...bindings, ...more }),
  }
}

/**
 * The app logger. Inside a request or job it uses the settings of the app that is running (level,
 * redaction) and adds `requestId` and `userId`; elsewhere it logs at `info` with default redaction.
 *
 * @example
 * import { logger } from 'temenos'
 *
 * logger.info('loan created', { loanId: 12 })
 * logger.error('reminder failed', { err })
 */
export const logger: Logger = {
  debug: (message, fields) => current().debug(message, fields),
  info: (message, fields) => current().info(message, fields),
  warn: (message, fields) => current().warn(message, fields),
  error: (message, fields) => current().error(message, fields),
  child: (bindings) => lazyChild(bindings),
}

/**
 * Changes an app's log level while it runs, for the whole app or for one part of it: a module
 * (`logger.child({ module: 'loans' })`), a plugin (`'redis'`) or a job (`'send-reminders'`).
 * Returns the level it had before, so it can be put back.
 *
 * @example
 * import { setLogLevel } from 'temenos'
 *
 * setLogLevel(app, 'debug', 'redis') // only the redis plugin's lines
 * const before = setLogLevel(app, 'debug')
 * // ...later
 * setLogLevel(app, before)
 */
export function setLogLevel(app: object, level: LogLevelSetting, part?: string): LogLevelSetting {
  const settings = loggerSettingsOf(app)
  if (!settings) {
    throw new TemenosConfigError('setLogLevel(app, level): pass the app made by createApp().')
  }
  if (!LEVELS.includes(level)) {
    throw new TemenosConfigError(
      `setLogLevel(app, '${level}'): '${level}' is not a log level. Use 'debug', 'info', 'warn', 'error' or 'silent'.`,
    )
  }
  if (part === undefined) {
    const before = settings.level
    settings.level = level
    return before
  }
  settings.levels ??= Object.create(null) as Record<string, LogLevelSetting>
  const before = settings.levels[part] ?? settings.level
  settings.levels[part] = level
  return before
}
