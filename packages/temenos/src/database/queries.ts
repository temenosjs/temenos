import { getAppConfig } from '../app/config'
import { getContext, type RequestContext, rootContext } from '../context'
import type { Logger } from '../logger/logger'
import {
  type HistogramSeries,
  header,
  histogramLines,
  newHistogram,
  observe,
} from '../metrics/text'
import { currentRegistry, type Registry } from '../plugins/registry'

/**
 * Slow queries, and the same query run over and over by one request (N+1), as the database plugins
 * report them through `queryStarted()` (ADR-191). Statements are kept and logged without their
 * values.
 */

/** Seconds; finer at the low end, where an indexed query answers. */
const BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
/** The most of a statement a log line shows. */
const MAX_SHOWN = 500
/** The most of a statement that is read: a bulk insert can be megabytes. */
const MAX_READ = 5_000
/** Statements whose text without values is remembered; past it the cache starts over. */
const MAX_TEXTS = 1_000
/** Different statements counted in one request. */
const MAX_PER_REQUEST = 200
/** One route's repeated query is logged at most this often. */
const REPEAT_LOG_MS = 60_000
/** Routes and queries remembered for that. */
const MAX_REPEATS = 1_000

const PARTS =
  /'(?:[^'\\]|\\.|'')*(?:'|$)|\$((?:[A-Za-z_]\w*)?)\$[\s\S]*?(?:\$\1\$|$)|"(?:[^"]|"")*(?:"|$)|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\$?\b\d+(?:\.\d+)?\b|\s+/g
const LISTS = /\(\s*\?(?:\s*,\s*\?)*\s*\)/g
const ROWS = /\(\?\)(?:\s*,\s*\(\?\))+/g

/**
 * A statement without the values written into it, so it can be logged and compared: strings,
 * numbers and placeholders become `?`, and a list of them `(?)`, however long it is.
 */
export function withoutValues(statement: string): string {
  return statement
    .slice(0, MAX_READ)
    .replace(PARTS, (part) => {
      const first = part[0] as string
      if (first === "'") return '?'
      // an identifier in Postgres, but a string in MySQL's default mode: keep what looks like a name
      if (first === '"') return /^"[\w$ .-]*"$/.test(part) ? part : '?'
      if (part.startsWith('--') || part.startsWith('/*')) return ' '
      return /\s/.test(first) ? ' ' : '?'
    })
    .replace(LISTS, '(?)')
    .replace(ROWS, '(?)')
    .replace(/ {2,}/g, ' ')
    .trim()
}

const texts = new Map<string, string>()
function textOf(statement: string): string {
  let text = texts.get(statement)
  if (text === undefined) {
    text = withoutValues(statement)
    if (statement.length > MAX_READ) return text
    if (texts.size >= MAX_TEXTS) texts.clear()
    texts.set(statement, text)
  }
  return text
}

const shown = (text: string) => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}...` : text)
const round = (ms: number) => Math.round(ms * 100) / 100

/** What one request ran. */
interface RequestQueries {
  count: number
  ms: number
  readonly byText: Map<string, { count: number; ms: number }>
}

interface QueryFigures {
  readonly durations: HistogramSeries
  slow: number
  repeated: number
  /** Route and statement → when its repetition was last logged. */
  readonly logged: Map<string, number>
}

const figures = new WeakMap<Registry, QueryFigures>()
/** What a request ran, kept on its own context. */
const QUERIES = Symbol('temenos.queries')
type Bound = RequestContext & { [QUERIES]?: RequestQueries }

function figuresOf(registry: Registry): QueryFigures {
  let found = figures.get(registry)
  if (!found) {
    found = { durations: newHistogram(BUCKETS), slow: 0, repeated: 0, logged: new Map() }
    figures.set(registry, found)
  }
  return found
}

const nothing = () => {}
/** `BEGIN`, `SAVEPOINT` and the like come with every transaction: not a sign of N+1. */
const CONTROL =
  /^(?:begin|start transaction|commit|rollback|savepoint|release|set|select set_config)\b/i

/**
 * Tells the app that a query starts; call the returned function when it ended, failed or not. The
 * app then logs it when it is slow, notices when one request runs the same query many times, and
 * counts it on `/metrics` (`createApp({ logger: { queries } })`). For database plugins, and for a
 * client of your own that no plugin knows. Outside a request or job it does nothing.
 *
 * Values written into the statement are never logged: strings and numbers are replaced by `?`.
 *
 * @example
 * import { queryStarted } from 'temenos'
 *
 * async function run(sql: string, values: unknown[]) {
 *   const ended = queryStarted(sql)
 *   try {
 *     return await client.query(sql, values)
 *   } finally {
 *     ended()
 *   }
 * }
 */
export function queryStarted(statement: string): () => void {
  const context = getContext()
  const registry = context && currentRegistry()
  if (!registry) return nothing
  const root = rootContext(context)
  const started = performance.now()
  let ended = false
  return () => {
    if (ended) return
    ended = true
    const ms = performance.now() - started
    const state = figuresOf(registry)
    observe(state.durations, BUCKETS, ms / 1000)
    const settings = getAppConfig(registry.app).logger.queries
    if (!settings) return
    if (settings.slowMs !== undefined && ms > settings.slowMs) {
      state.slow++
      // a driver may end a query outside the request it belongs to, so the ids are given
      registry.logger
        .child({ requestId: root.requestId, ...(root.user && { userId: root.user.id }) })
        .warn('slow query', { durationMs: round(ms), query: shown(textOf(statement)) })
    }
    let ran = (root as Bound)[QUERIES]
    if (!ran) {
      ran = { count: 0, ms: 0, byText: new Map() }
      ;(root as Bound)[QUERIES] = ran
    }
    ran.count++
    ran.ms += ms
    if (settings.repeated === undefined || CONTROL.test(statement)) return
    const text = textOf(statement)
    const same = ran.byText.get(text)
    if (same) {
      same.count++
      same.ms += ms
    } else if (ran.byText.size < MAX_PER_REQUEST) ran.byText.set(text, { count: 1, ms })
  }
}

/** How many queries the request ran and how long they took together, or `undefined` for none. */
export function queriesOf(
  context: RequestContext | undefined,
): { count: number; ms: number } | undefined {
  const ran = context && (rootContext(context) as Bound)[QUERIES]
  return ran && { count: ran.count, ms: round(ran.ms) }
}

/**
 * Called when a request was answered: logs the query it ran most often, when that is `repeated`
 * times or more. A route's query is logged once a minute; every time is counted.
 */
export function reportRepeatedQueries(
  registry: Registry,
  logger: Logger,
  context: RequestContext | undefined,
  request: { method: string; route: string | undefined },
): void {
  const ran = context && (rootContext(context) as Bound)[QUERIES]
  if (!ran) return
  const limit = getAppConfig(registry.app).logger.queries?.repeated
  if (limit === undefined || ran.count < limit) return
  let worst: [string, { count: number; ms: number }] | undefined
  for (const entry of ran.byText) {
    if (entry[1].count >= limit && (!worst || entry[1].count > worst[1].count)) worst = entry
  }
  if (!worst) return
  const [query, { count, ms }] = worst
  const state = figuresOf(registry)
  state.repeated++
  const key = `${request.method} ${request.route} ${query}`
  const now = performance.now()
  const last = state.logged.get(key)
  if (last !== undefined && now - last < REPEAT_LOG_MS) return
  if (state.logged.size >= MAX_REPEATS) state.logged.clear()
  state.logged.set(key, now)
  logger.warn('one request ran the same query many times (N+1)', {
    method: request.method,
    ...(request.route && { route: request.route }),
    times: count,
    durationMs: round(ms),
    query: shown(query),
  })
}

export function renderQueryMetrics(registry: Registry): string {
  const state = figures.get(registry)
  if (!state) return ''
  return `${[
    ...header('temenos_db_query_duration_seconds', 'histogram', 'Time a query took, all together.'),
    ...histogramLines('temenos_db_query_duration_seconds', BUCKETS, state.durations),
    ...header(
      'temenos_db_slow_queries_total',
      'counter',
      'Queries slower than logger.queries.slowMs.',
    ),
    `temenos_db_slow_queries_total ${state.slow}`,
    ...header(
      'temenos_db_repeated_queries_total',
      'counter',
      'Requests that ran one query logger.queries.repeated times or more (N+1).',
    ),
    `temenos_db_repeated_queries_total ${state.repeated}`,
  ].join('\n')}\n`
}
