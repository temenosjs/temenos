import { writeSync } from 'node:fs'
import { getContext } from '../context'
import { activeTrace } from '../tracing'
import { formatPretty } from './pretty'
import { type RedactRules, redact, scrubSecrets } from './redact'

/** The level of one log line. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
/** A level setting: the lowest level written, or `'silent'` for none. */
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

/** How lines are written: one JSON object per line, or a readable coloured line for a terminal. */
export type LogFormat = 'json' | 'pretty'

/**
 * One log line as an object, after level checks and redaction: what is written as JSON, and what a
 * plugin's `onLog` receives.
 */
export interface LogRecord {
  /** `'debug'`, `'info'`, `'warn'` or `'error'`. */
  readonly level: LogLevel
  /** When it was written, ISO 8601. */
  readonly time: string
  /** The message. */
  readonly msg: string
  /** `requestId`, `userId`, `tenantId`, `traceId`, `spanId` when there are, then the fields logged. */
  readonly [field: string]: unknown
}

/** Receives every line the app writes (see the plugin context's `onLog`). */
export type LogSink = (record: LogRecord) => void

export interface LoggerSettings {
  /** Lowest level written. Changed at runtime by `setLogLevel`. */
  level: LogLevelSetting
  /**
   * Levels for named parts of the app, read from the line's `module`, `plugin` or `job` field
   * (`{ redis: 'debug' }`). A part without an entry follows `level`.
   */
  levels?: Record<string, LogLevelSetting>
  /** Default `'json'`. */
  format?: LogFormat
  /** Called with every line written, after the line itself. A sink that throws is skipped. */
  sinks?: LogSink[]
  /** Extra redaction entries (see `createApp({ logger: { redact } })`). */
  redact: readonly string[]
  /** Field names flagged `pii`/`secret` in the app's route schemas, read at log time. */
  flaggedKeys: () => ReadonlySet<string>
  /** Where lines go. Default: standard output. */
  write?: (line: string) => void
}

const stdout = (line: string) => void process.stdout.write(`${line}\n`)

/** Lines held for one turn of the event loop; flushed once it ends, past 64 KB, or on an error line. */
let pending = ''
/** Bytes a full pipe refused, written before `pending` on the next try. */
let unwritten: Uint8Array | undefined
let scheduled = false
let exitHooked = false
const FLUSH_AT = 64 * 1024
/** `process.stdout.write` as the runtime made it. One the app replaced (a test spy, a log shipper) is honoured. */
const runtimeWrite = process.stdout.write

/** Writes the buffered log lines now; harmless when nothing is buffered. */
function flushLogs(): void {
  scheduled = false
  if (!pending && !unwritten) return
  if (process.stdout.write !== runtimeWrite) {
    if (unwritten) process.stdout.write(unwritten)
    if (pending) process.stdout.write(pending)
    unwritten = undefined
    pending = ''
    return
  }
  // Straight to the file descriptor, and what the pipe refuses stays here: handed to the runtime's
  // stream instead, it would be dropped at `process.exit` (Bun writes no more than the pipe takes).
  const fresh = pending ? Buffer.from(pending) : undefined
  const bytes = unwritten && fresh ? Buffer.concat([unwritten, fresh]) : (unwritten ?? fresh)
  pending = ''
  unwritten = undefined
  if (!bytes) return
  let offset = 0
  try {
    while (offset < bytes.length) offset += writeSync(1, bytes, offset)
  } catch (error) {
    // standard output closed: nothing more can be written
    if ((error as { code?: string }).code !== 'EAGAIN') return
    // Bun keeps fd 1 non-blocking, so a full pipe answers EAGAIN: try again shortly
    unwritten = bytes.subarray(offset)
    scheduled = true
    setTimeout(flushLogs, 2)
  }
}

/** At `process.exit`: the pipe may be full, so wait a millisecond at a time, for at most two seconds. */
function writeAllSync(bytes: Uint8Array): void {
  const pause = new Int32Array(new SharedArrayBuffer(4))
  let offset = 0
  const giveUpAt = Date.now() + 2000
  while (offset < bytes.length && Date.now() < giveUpAt) {
    try {
      offset += writeSync(1, bytes, offset)
    } catch (error) {
      if ((error as { code?: string }).code !== 'EAGAIN') return
      Atomics.wait(pause, 0, 0, 1)
    }
  }
}

/**
 * Standard output with one write per event-loop turn instead of one per line: a write to a pipe (a
 * container's log collector) costs about 5 µs, which every request paid for its log line. Lines are
 * written whole and in order; an `error` line flushes at once, and whatever is still buffered at
 * `process.exit` (a crash included) is written synchronously. What can be lost is the current
 * turn's lines if the process is killed outright (SIGKILL, out of memory). Off under
 * `NODE_ENV=test`, so tests see each line at once.
 */
function bufferedStdout(line: string, level: LogLevel): void {
  pending += `${line}\n`
  if (!exitHooked) {
    exitHooked = true
    // `exit` handlers must be synchronous; an async stdout write there would be dropped
    process.on('exit', () => {
      if (process.stdout.write !== runtimeWrite) {
        flushLogs()
        return
      }
      const fresh = pending ? Buffer.from(pending) : undefined
      const bytes = unwritten && fresh ? Buffer.concat([unwritten, fresh]) : (unwritten ?? fresh)
      pending = ''
      unwritten = undefined
      if (bytes) writeAllSync(bytes)
    })
  }
  // while the pipe is full, the retry timer flushes; forcing it here would only grow the copy
  if (level === 'error' || (pending.length > FLUSH_AT && !unwritten)) flushLogs()
  else if (!scheduled) {
    scheduled = true
    setImmediate(flushLogs)
  }
}

/** What a line keeps when its fields could not be read. */
const KEPT = new Set(['level', 'time', 'msg', 'requestId', 'traceId', 'spanId'])

/** Fields that name a part of the app, narrowest first. */
const PARTS = ['job', 'plugin', 'module'] as const

export function createLogger(
  settings: LoggerSettings,
  bindings: Record<string, unknown> = {},
): Logger {
  // a logger without bindings (the app's own, which writes every request line) skips copying them
  const hasBindings = Object.keys(bindings).length > 0
  const write: (line: string, level: LogLevel) => void =
    settings.write ?? (process.env.NODE_ENV === 'test' ? stdout : bufferedStdout)
  // the parts of the app this logger speaks for, for `levels`: the narrowest with an entry wins
  const parts = PARTS.map((key) => bindings[key]).filter(
    (name): name is string => typeof name === 'string',
  )
  const threshold = (): LogLevelSetting => {
    const levels = settings.levels
    if (parts.length && levels) {
      for (const part of parts) {
        const own = levels[part]
        if (typeof own === 'string') return own
      }
    }
    return settings.level
  }
  const emit = (level: LogLevel, message: string, fields?: Record<string, unknown>) => {
    if (RANK[level] < RANK[threshold()]) return
    const rules: RedactRules = { keys: settings.flaggedKeys(), paths: settings.redact }
    const context = getContext()
    // filled field by field: every request writes a line, and spreads made four objects for it
    const record: LogRecord & Record<string, unknown> = {
      level,
      time: new Date().toISOString(),
      msg: scrubSecrets(typeof message === 'string' ? message : String(message)),
    }
    if (context) {
      const { user, tenantId } = context
      record.requestId = context.requestId
      if (user) record.userId = (user as { id?: unknown }).id
      if (tenantId) record.tenantId = tenantId
      const trace = activeTrace()
      if (trace) Object.assign(record, trace)
    }
    // a field that cannot be read or written as JSON never fails the code that logs: the line is
    // written without its fields
    let line: string
    try {
      if (hasBindings) Object.assign(record, redact(bindings, rules))
      if (fields) Object.assign(record, redact(fields, rules))
      line = settings.format === 'pretty' ? formatPretty(record) : JSON.stringify(record)
    } catch {
      for (const key of Object.keys(record)) {
        if (!KEPT.has(key)) delete record[key]
      }
      record.fields = '[Unreadable]'
      line = JSON.stringify(record)
    }
    write(line, level)
    const sinks = settings.sinks
    if (sinks?.length) {
      for (const sink of sinks) {
        try {
          sink(record)
        } catch {
          // a log exporter must never break the code that logs
        }
      }
    }
  }
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: (extra) => createLogger(settings, { ...bindings, ...extra }),
  }
}

/** The settings of each app's logger, so `setLogLevel(app, ...)` can change them while it runs. */
const appSettings = new WeakMap<object, LoggerSettings>()

export function registerLoggerSettings(app: object, settings: LoggerSettings): void {
  appSettings.set(app, settings)
}

export function loggerSettingsOf(app: object): LoggerSettings | undefined {
  return appSettings.get(app)
}
