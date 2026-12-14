import { getContext } from '../context'
import { activeTrace } from '../tracing'
import { type RedactRules, redact, scrubSecrets } from './redact'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogLevelSetting = LogLevel | 'silent'

export const LEVELS: readonly LogLevelSetting[] = ['debug', 'info', 'warn', 'error', 'silent']
const RANK: Record<LogLevelSetting, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
}

/** The app logger: one JSON line per call, with the request id and user id added automatically. */
export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  /** Put an `Error` in a field (`{ err }`) to log its message, stack and cause. */
  error(message: string, fields?: Record<string, unknown>): void
  /** A logger that adds `bindings` to every line. */
  child(bindings: Record<string, unknown>): Logger
}

export interface LoggerSettings {
  level: LogLevelSetting
  /** Extra redaction entries (see `createApp({ logger: { redact } })`). */
  redact: readonly string[]
  /** Field names flagged `pii`/`secret` in the app's route schemas, read at log time. */
  flaggedKeys: () => ReadonlySet<string>
  /** Where lines go. Default: standard output. */
  write?: (line: string) => void
}

const stdout = (line: string) => void process.stdout.write(`${line}\n`)

export function createLogger(
  settings: LoggerSettings,
  bindings: Record<string, unknown> = {},
): Logger {
  // a logger without bindings (the app's own, which writes every request line) skips copying them
  const hasBindings = Object.keys(bindings).length > 0
  const emit = (level: LogLevel, message: string, fields?: Record<string, unknown>) => {
    if (RANK[level] < RANK[settings.level]) return
    const rules: RedactRules = { keys: settings.flaggedKeys(), paths: settings.redact }
    const context = getContext()
    const record = {
      level,
      time: new Date().toISOString(),
      msg: scrubSecrets(message),
      ...(context && {
        requestId: context.requestId,
        ...(context.user && { userId: (context.user as { id?: unknown }).id }),
        ...(context.tenantId && { tenantId: context.tenantId }),
        ...activeTrace(),
      }),
      ...(hasBindings ? (redact(bindings, rules) as object) : {}),
      ...(fields ? (redact(fields, rules) as object) : {}),
    }
    ;(settings.write ?? stdout)(JSON.stringify(record))
  }
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: (extra) => createLogger(settings, { ...bindings, ...extra }),
  }
}
