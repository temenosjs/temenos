import type { LogRecord } from './logger'

/** Colour in the readable format: a terminal, unless `NO_COLOR` is set; `FORCE_COLOR` forces it. */
function colorOn(): boolean {
  const env = process.env
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return env.FORCE_COLOR !== '0'
  if (env.TERM === 'dumb') return false
  return process.stdout.isTTY === true
}

let color: boolean | undefined
function paint(code: string, text: string): string {
  if (color === undefined) color = colorOn()
  return color ? `\x1b[${code}m${text}\x1b[0m` : text
}

const LEVEL_STYLE = { debug: '90', info: '32', warn: '33', error: '31;1' } as const
const LEVEL_TEXT = { debug: 'DEBUG', info: 'INFO ', warn: 'WARN ', error: 'ERROR' } as const

/** Fields shown in the head of the line, or folded into it, instead of as `key=value`. */
const HEAD = new Set(['level', 'time', 'msg'])
const REQUEST = new Set(['method', 'path', 'route', 'status', 'durationMs'])

function statusStyle(status: number): string {
  return status >= 500 ? '31' : status >= 400 ? '33' : status >= 300 ? '36' : '32'
}

function value(field: unknown): string {
  if (typeof field === 'string') return /^[^\s="]+$/.test(field) ? field : JSON.stringify(field)
  if (field === undefined) return 'undefined'
  return JSON.stringify(field) ?? String(field)
}

type ErrorFields = { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown }

function isErrorShape(field: unknown): field is ErrorFields {
  return (
    typeof field === 'object' &&
    field !== null &&
    typeof (field as ErrorFields).message === 'string' &&
    'stack' in field
  )
}

/** The stack of a logged error (and of its causes), indented under the line. */
function errorBlock(error: ErrorFields, depth = 0): string {
  const stack =
    typeof error.stack === 'string'
      ? error.stack
      : `${String(error.name)}: ${String(error.message)}`
  let text = stack
    .split('\n')
    .map((line, i) => (i === 0 ? `    ${line}` : `      ${paint('2', line.trim())}`))
    .join('\n')
  if (depth < 5 && isErrorShape(error.cause)) {
    text += `\n    ${paint('2', 'caused by:')}\n${errorBlock(error.cause, depth + 1)}`
  }
  return text
}

/**
 * One log line for people reading a terminal:
 * `12:04:05.123 INFO  GET /books/12 200 3.42ms  requestId=4f1c...`.
 * Request lines read as `method path status duration`; an error's stack follows on its own lines.
 * The same fields as the JSON line, nothing hidden or added (redaction happened before).
 */
export function formatPretty(record: LogRecord): string {
  const time = record.time.slice(11, 23)
  const level = record.level
  let line = `${paint('2', time)} ${paint(LEVEL_STYLE[level], LEVEL_TEXT[level])} `
  const isRequest =
    record.msg === 'request' && typeof record.method === 'string' && 'status' in record
  if (isRequest) {
    const status = Number(record.status)
    line += `${paint('1', String(record.method))} ${String(record.path ?? '')} ${paint(statusStyle(status), String(status))}`
    if (typeof record.durationMs === 'number') line += ` ${paint('2', `${record.durationMs}ms`)}`
  } else {
    line += level === 'debug' ? record.msg : paint('1', record.msg)
  }
  const blocks: string[] = []
  for (const key of Object.keys(record)) {
    if (HEAD.has(key) || (isRequest && REQUEST.has(key) && key !== 'route')) continue
    const field = record[key]
    if (field === undefined) continue
    if (isErrorShape(field)) {
      line += `  ${paint('2', `${key}=`)}${value(field.message)}`
      blocks.push(errorBlock(field))
      continue
    }
    // the route pattern only says something when it differs from the path
    if (isRequest && key === 'route' && field === record.path) continue
    line += `  ${paint('2', `${key}=`)}${value(field)}`
  }
  return blocks.length ? `${line}\n${blocks.join('\n')}` : line
}
