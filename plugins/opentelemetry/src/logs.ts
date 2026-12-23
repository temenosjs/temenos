import { type Logger, ROOT_CONTEXT, SeverityNumber, TraceFlags, trace } from '@opentelemetry/api'
import type { LogRecord, LogSink } from 'temenos'

const SEVERITY = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
} as const

/** Fields that become the record's own parts (time, severity, body, trace) instead of attributes. */
const OWN = new Set(['level', 'time', 'msg', 'traceId', 'spanId'])

type ErrorFields = { name?: unknown; message?: unknown; stack?: unknown }
const isError = (value: unknown): value is ErrorFields =>
  typeof value === 'object' && value !== null && 'message' in value && 'stack' in value

/**
 * Turns each Temenos JS log line into an OpenTelemetry log record: the message as the body, the level
 * as the severity, the line's trace and span as the record's context (so a backend links the log to
 * its trace), and every other field as an attribute (`requestId`, `userId`, `tenantId`, yours). An
 * error field also sets `exception.type`, `exception.message` and `exception.stacktrace`.
 * The line was already redacted when it reaches here.
 */
export function logSink(otel: Logger): LogSink {
  return (record: LogRecord) => {
    const attributes: Record<string, unknown> = {}
    let error: ErrorFields | undefined
    for (const key of Object.keys(record)) {
      if (OWN.has(key)) continue
      const value = record[key]
      if (value === undefined) continue
      attributes[key] = value
      if (!error && isError(value)) error = value
    }
    if (error) {
      if (typeof error.name === 'string') attributes['exception.type'] = error.name
      if (typeof error.message === 'string') attributes['exception.message'] = error.message
      if (typeof error.stack === 'string') attributes['exception.stacktrace'] = error.stack
    }
    const traceId = record.traceId
    const spanId = record.spanId
    otel.emit({
      timestamp: new Date(record.time),
      severityNumber: SEVERITY[record.level],
      severityText: record.level.toUpperCase(),
      body: record.msg,
      attributes: attributes as never,
      ...(typeof traceId === 'string' &&
        typeof spanId === 'string' && {
          context: trace.setSpanContext(ROOT_CONTEXT, {
            traceId,
            spanId,
            traceFlags: TraceFlags.SAMPLED,
          }),
        }),
    })
  }
}
