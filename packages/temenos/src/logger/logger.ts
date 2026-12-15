import { writeSync } from 'node:fs'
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

export function createLogger(
  settings: LoggerSettings,
  bindings: Record<string, unknown> = {},
): Logger {
  // a logger without bindings (the app's own, which writes every request line) skips copying them
  const hasBindings = Object.keys(bindings).length > 0
  const write: (line: string, level: LogLevel) => void =
    settings.write ?? (process.env.NODE_ENV === 'test' ? stdout : bufferedStdout)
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
    write(JSON.stringify(record), level)
  }
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: (extra) => createLogger(settings, { ...bindings, ...extra }),
  }
}
