import {
  type HistogramSeries,
  header,
  histogramLines,
  newHistogram,
  observe,
} from '../metrics/text'
import { Database, type DatabasePool } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'

/**
 * The database lines of `/metrics` (ADR-132): the pool's figures when the driver tells them, and
 * what every driver shows through `transaction()`: transactions open now, how long each waited for
 * its connection, and statements or connection waits that timed out.
 */

/** Seconds; finer at the low end, where a healthy pool answers. */
const WAIT_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]

export type DatabaseTimeout = 'statement' | 'connection'

interface DatabaseFigures {
  open: number
  readonly wait: HistogramSeries
  readonly timeouts: Record<DatabaseTimeout, number>
}

const figures = new WeakMap<Registry, DatabaseFigures>()

function figuresOf(registry: Registry): DatabaseFigures {
  let found = figures.get(registry)
  if (!found) {
    found = { open: 0, wait: newHistogram(WAIT_BUCKETS), timeouts: { statement: 0, connection: 0 } }
    figures.set(registry, found)
  }
  return found
}

/**
 * Called when an outermost transaction asked for its connection; the returned function when its
 * work starts (it has a connection and BEGIN ran). That function returns the one to call when the
 * transaction ends.
 */
export function transactionRequested(registry: Registry): () => () => void {
  const asked = performance.now()
  return () => {
    const state = figuresOf(registry)
    observe(state.wait, WAIT_BUCKETS, (performance.now() - asked) / 1000)
    state.open++
    let ended = false
    return () => {
      if (ended) return
      ended = true
      state.open = Math.max(0, state.open - 1)
    }
  }
}

/**
 * Whether `error` is the database giving up waiting (a statement timeout, or no free connection),
 * as the database provider tells it. Counts it for `/metrics`. Never throws.
 */
export function databaseTimeout(
  registry: Registry | undefined,
  error: unknown,
): DatabaseTimeout | undefined {
  if (!registry) return undefined
  const provider = getProvider(registry, Database)
  if (!provider?.timeout) return undefined
  let kind: DatabaseTimeout | undefined
  try {
    kind = provider.timeout(error)
  } catch {
    return undefined // a broken check must not hide the original error
  }
  if (kind !== 'statement' && kind !== 'connection') return undefined
  figuresOf(registry).timeouts[kind]++
  return kind
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

function poolOf(registry: Registry): DatabasePool | undefined {
  try {
    return getProvider(registry, Database)?.pool?.()
  } catch (error) {
    registry.logger.debug('the database pool figures could not be read', { err: error })
    return undefined
  }
}

export function renderDatabaseMetrics(registry: Registry): string {
  if (!getProvider(registry, Database)) return ''
  const state = figuresOf(registry)
  const out: string[] = []
  const pool = poolOf(registry)
  if (pool) {
    if (isCount(pool.max)) {
      out.push(...header('temenos_db_pool_max', 'gauge', 'The most connections the pool opens.'))
      out.push(`temenos_db_pool_max ${pool.max}`)
    }
    if (isCount(pool.open) || isCount(pool.idle)) {
      out.push(
        ...header(
          'temenos_db_pool_connections',
          'gauge',
          'Open connections of the pool, by state (busy or idle).',
        ),
      )
      if (isCount(pool.open) && isCount(pool.idle)) {
        out.push(`temenos_db_pool_connections{state="busy"} ${Math.max(0, pool.open - pool.idle)}`)
      }
      if (isCount(pool.idle)) out.push(`temenos_db_pool_connections{state="idle"} ${pool.idle}`)
    }
    if (isCount(pool.waiting)) {
      out.push(
        ...header(
          'temenos_db_pool_waiting',
          'gauge',
          'Queries or transactions waiting for a connection to come free.',
        ),
      )
      out.push(`temenos_db_pool_waiting ${pool.waiting}`)
    }
  }
  out.push(
    ...header(
      'temenos_db_transactions_open',
      'gauge',
      'Transactions open now on this instance (each holds a connection).',
    ),
  )
  out.push(`temenos_db_transactions_open ${state.open}`)
  out.push(
    ...header(
      'temenos_db_transaction_wait_seconds',
      'histogram',
      'Time a transaction waited for its connection and BEGIN. Grows when the pool is too small.',
    ),
  )
  out.push(...histogramLines('temenos_db_transaction_wait_seconds', WAIT_BUCKETS, state.wait))
  out.push(
    ...header(
      'temenos_db_timeouts_total',
      'counter',
      'Statements that ran past the statement timeout, and waits for a connection that timed out.',
    ),
  )
  out.push(`temenos_db_timeouts_total{kind="statement"} ${state.timeouts.statement}`)
  out.push(`temenos_db_timeouts_total{kind="connection"} ${state.timeouts.connection}`)
  return `${out.join('\n')}\n`
}
