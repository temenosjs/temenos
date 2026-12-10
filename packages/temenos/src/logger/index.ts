import type { RequestContext } from '../context'
import { getContext, rootContext } from '../context'
import { createLogger, type Logger } from './logger'

export { createLogger, LEVELS, type Logger, type LogLevelSetting } from './logger'
export { registerSecretValue } from './redact'

const fallback = createLogger({ level: 'info', redact: [], flaggedKeys: () => new Set() })
const bound = new WeakMap<RequestContext, Logger>()

/** Ties the current request to its app's logger, so `logger` in services uses the app's settings. */
export function bindLogger(context: RequestContext, logger: Logger): void {
  bound.set(rootContext(context), logger)
}

function current(): Logger {
  const context = getContext()
  return (context && bound.get(rootContext(context))) ?? fallback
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
