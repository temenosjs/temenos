import { TemenosConfigError } from '../errors/config-error'
import { currentRegistry } from '../plugins/registry'

/**
 * Metrics the app defines itself, served on `/metrics` next to the built-in request figures
 * (DESIGN §17, ADR-120). Kept in this process's memory, like the built-in ones: each instance
 * serves its own and Prometheus adds them up.
 */

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/
const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/
/** Names the framework writes itself; an app metric cannot take them. */
const RESERVED = /^(http_|process_|temenos_)/
/** Label sets kept per metric; past this a new one is dropped (and logged once). */
const MAX_SERIES = 1000
/** Seconds, the same as the request histogram. */
const DEFAULT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]

/** A label set: a value for every label the metric declared. */
export type MetricLabels<L extends string> = { readonly [K in L]: string | number }

/** A number that only goes up: requests, loans opened, fines paid. Its name ends in `_total`. */
export interface Counter<L extends string = never> {
  readonly name: string
  /** Adds `by` (default 1; never negative). */
  inc(...args: [L] extends [never] ? [by?: number] : [labels: MetricLabels<L>, by?: number]): void
}

/** A number that goes up and down: books on loan right now, queue length. */
export interface Gauge<L extends string = never> {
  readonly name: string
  set(
    ...args: [L] extends [never] ? [value: number] : [value: number, labels: MetricLabels<L>]
  ): void
  inc(...args: [L] extends [never] ? [by?: number] : [labels: MetricLabels<L>, by?: number]): void
  dec(...args: [L] extends [never] ? [by?: number] : [labels: MetricLabels<L>, by?: number]): void
}

/** How values spread, in buckets: durations, sizes. Prometheus computes percentiles from it. */
export interface Histogram<L extends string = never> {
  readonly name: string
  observe(
    ...args: [L] extends [never] ? [value: number] : [value: number, labels: MetricLabels<L>]
  ): void
  /** Runs `fn` and observes how long it took, in seconds (also when it throws). */
  time<T>(
    ...args: [L] extends [never]
      ? [fn: () => Promise<T> | T]
      : [labels: MetricLabels<L>, fn: () => Promise<T> | T]
  ): Promise<T>
}

/** What every metric is given. */
export interface MetricOptions<L extends string> {
  /** One line saying what it counts; shown as `# HELP`. */
  help: string
  /** The label names. Keep their values few (a status, a kind), never ids or emails. */
  labels?: readonly L[]
}

export interface HistogramOptions<L extends string> extends MetricOptions<L> {
  /** Upper bounds, ascending. Default: seconds from 5 ms to 10 s. */
  buckets?: readonly number[]
}

type Kind = 'counter' | 'gauge' | 'histogram'

interface Series {
  labels: string[]
  value: number
  counts?: number[]
  sum?: number
}

interface Metric {
  name: string
  kind: Kind
  help: string
  labels: readonly string[]
  buckets: readonly number[]
  series: Map<string, Series>
  warned: boolean
}

const defined = new Map<string, Metric>()

const escapeLabel = (value: string) =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')
const escapeHelp = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n')

function define(
  kind: Kind,
  name: string,
  options: HistogramOptions<string> | undefined,
  internal: boolean,
): Metric {
  const what = `metrics.${kind}('${name}')`
  if (typeof name !== 'string' || !NAME.test(name)) {
    throw new TemenosConfigError(
      `${what}: a metric name is letters, digits and underscores, not starting with a digit, such as 'loans_opened_total'.`,
    )
  }
  if (!internal && RESERVED.test(name)) {
    throw new TemenosConfigError(
      `${what}: names starting with http_, process_ or temenos_ are the framework's own. Use your app's name as the prefix, such as 'library_loans_opened_total'.`,
    )
  }
  if (kind === 'counter' && !name.endsWith('_total')) {
    throw new TemenosConfigError(
      `${what}: a counter's name ends in _total (Prometheus convention), such as '${name}_total'.`,
    )
  }
  if (!options || typeof options.help !== 'string' || !options.help.trim()) {
    throw new TemenosConfigError(
      `${what}: give a help text saying what it counts: { help: 'Loans opened' }.`,
    )
  }
  const labels = [...(options.labels ?? [])]
  for (const label of labels) {
    if (!LABEL.test(label) || label.startsWith('__') || label === 'le') {
      throw new TemenosConfigError(
        `${what}: '${label}' cannot be a label name (letters, digits and underscores; not 'le').`,
      )
    }
  }
  if (new Set(labels).size !== labels.length) {
    throw new TemenosConfigError(`${what}: a label is named twice.`)
  }
  const buckets = kind === 'histogram' ? [...(options.buckets ?? DEFAULT_BUCKETS)] : []
  if (
    kind === 'histogram' &&
    (buckets.length === 0 ||
      buckets.some((b, i) => !Number.isFinite(b) || (i > 0 && b <= (buckets[i - 1] as number))))
  ) {
    throw new TemenosConfigError(`${what}: buckets must be finite numbers in ascending order.`)
  }

  const found = defined.get(name)
  if (found) {
    // the same definition again (a module loaded twice, tests): the one metric is shared
    if (
      found.kind === kind &&
      found.labels.join() === labels.join() &&
      found.buckets.join() === buckets.join()
    ) {
      return found
    }
    throw new TemenosConfigError(
      `${what}: a ${found.kind} named '${name}' is already defined with other labels or buckets. A metric name means one thing.`,
    )
  }
  const metric: Metric = {
    name,
    kind,
    help: options.help.trim(),
    labels,
    buckets,
    series: new Map(),
    warned: false,
  }
  defined.set(name, metric)
  return metric
}

function seriesOf(metric: Metric, given: unknown): Series | undefined {
  const labels = (given ?? {}) as Record<string, unknown>
  const values: string[] = []
  for (const label of metric.labels) {
    const value = labels[label]
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new TemenosConfigError(
        `metric '${metric.name}': the label '${label}' needs a value (labels: ${metric.labels.join(', ')}).`,
      )
    }
    values.push(String(value))
  }
  for (const key of Object.keys(labels)) {
    if (!metric.labels.includes(key)) {
      throw new TemenosConfigError(
        `metric '${metric.name}' has no label '${key}'${metric.labels.length ? ` (labels: ${metric.labels.join(', ')})` : ''}.`,
      )
    }
  }
  const key = values.join('\u0000')
  let series = metric.series.get(key)
  if (!series) {
    if (metric.series.size >= MAX_SERIES) {
      if (!metric.warned) {
        metric.warned = true
        currentRegistry()?.logger.warn(
          `metric '${metric.name}' has ${MAX_SERIES} label sets; new ones are dropped. Label values must be few (a status, a kind), never ids.`,
        )
      }
      return undefined
    }
    series = {
      labels: values,
      value: 0,
      ...(metric.kind === 'histogram' && { counts: metric.buckets.map(() => 0), sum: 0 }),
    }
    metric.series.set(key, series)
  }
  return series
}

const checkNumber = (metric: Metric, value: unknown, what: string): number => {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new TemenosConfigError(`metric '${metric.name}': ${what} must be a number.`)
  }
  return value
}

function counterOf(metric: Metric): Counter<string> {
  return {
    name: metric.name,
    inc(...args: unknown[]) {
      const [labels, by] = metric.labels.length ? args : [undefined, args[0]]
      const amount = by === undefined ? 1 : checkNumber(metric, by, 'the amount')
      if (amount < 0) {
        throw new TemenosConfigError(
          `counter '${metric.name}' only goes up; use a gauge for values that go down.`,
        )
      }
      const series = seriesOf(metric, labels)
      if (series) series.value += amount
    },
  } as Counter<string>
}

function gaugeOf(metric: Metric): Gauge<string> {
  const add =
    (sign: 1 | -1) =>
    (...args: unknown[]) => {
      const [labels, by] = metric.labels.length ? args : [undefined, args[0]]
      const amount = by === undefined ? 1 : checkNumber(metric, by, 'the amount')
      const series = seriesOf(metric, labels)
      if (series) series.value += sign * amount
    }
  return {
    name: metric.name,
    set(value: unknown, labels?: unknown) {
      const series = seriesOf(metric, labels)
      if (series) series.value = checkNumber(metric, value, 'the value')
    },
    inc: add(1),
    dec: add(-1),
  } as unknown as Gauge<string>
}

function histogramOf(metric: Metric): Histogram<string> {
  const observe = (value: unknown, labels?: unknown) => {
    const seconds = checkNumber(metric, value, 'the value')
    const series = seriesOf(metric, labels)
    if (!series?.counts) return
    metric.buckets.forEach((le, i) => {
      if (seconds <= le) (series.counts as number[])[i] = ((series.counts as number[])[i] ?? 0) + 1
    })
    series.sum = (series.sum ?? 0) + seconds
    series.value++
  }
  return {
    name: metric.name,
    observe,
    async time(...args: unknown[]) {
      const [labels, fn] = (metric.labels.length ? args : [undefined, args[0]]) as [
        unknown,
        () => unknown,
      ]
      const started = performance.now()
      try {
        return await fn()
      } finally {
        observe((performance.now() - started) / 1000, labels)
      }
    },
  } as Histogram<string>
}

/**
 * Your own figures on `/metrics`, in Prometheus format, next to the request rate and latency the
 * framework records. Define each metric once, at the top level of a module (a `*.metrics.ts` file
 * or the service), then update it where things happen. Turn `/metrics` on with
 * `createApp({ ops: { metrics: true } })`.
 *
 * Label values must be few (a status, a kind, a plan), never ids or emails: each distinct set is
 * its own series. Names starting with `http_`, `process_` and `temenos_` are the framework's.
 *
 * @example
 * import { metrics } from 'temenos'
 *
 * export const loansOpened = metrics.counter('library_loans_opened_total', {
 *   help: 'Loans opened, by kind of member',
 *   labels: ['plan'],
 * })
 * export const booksOnLoan = metrics.gauge('library_books_on_loan', { help: 'Books out right now' })
 *
 * loansOpened.inc({ plan: member.plan })
 * booksOnLoan.inc()
 */
export const metrics = {
  /** A number that only goes up. The name ends in `_total`. */
  counter<const L extends string = never>(name: string, options: MetricOptions<L>): Counter<L> {
    return counterOf(define('counter', name, options, false)) as unknown as Counter<L>
  },
  /** A number that goes up and down. */
  gauge<const L extends string = never>(name: string, options: MetricOptions<L>): Gauge<L> {
    return gaugeOf(define('gauge', name, options, false)) as unknown as Gauge<L>
  },
  /** Values in buckets (seconds by default), for percentiles. */
  histogram<const L extends string = never>(
    name: string,
    options: HistogramOptions<L>,
  ): Histogram<L> {
    return histogramOf(define('histogram', name, options, false)) as unknown as Histogram<L>
  },
}

/** The framework's own metrics (`temenos_*`), kept with the app's. */
export const frameworkMetrics = {
  counter: <const L extends string = never>(name: string, options: MetricOptions<L>) =>
    counterOf(define('counter', name, options, true)) as unknown as Counter<L>,
  gauge: <const L extends string = never>(name: string, options: MetricOptions<L>) =>
    gaugeOf(define('gauge', name, options, true)) as unknown as Gauge<L>,
  histogram: <const L extends string = never>(name: string, options: HistogramOptions<L>) =>
    histogramOf(define('histogram', name, options, true)) as unknown as Histogram<L>,
}

const labelText = (names: readonly string[], values: string[], extra?: [string, string]) => {
  const pairs = names.map((n, i) => `${n}="${escapeLabel(values[i] ?? '')}"`)
  if (extra) pairs.push(`${extra[0]}="${escapeLabel(extra[1])}"`)
  return pairs.length ? `{${pairs.join(',')}}` : ''
}

/**
 * The defined metrics in Prometheus text format. A metric with labels shows once it has a
 * value; one without labels always shows (a counter at 0 is a fact too).
 */
export function renderAppMetrics(): string {
  const out: string[] = []
  for (const metric of defined.values()) {
    if (metric.labels.length === 0 && metric.series.size === 0) seriesOf(metric, undefined)
    if (metric.series.size === 0) continue
    out.push(`# HELP ${metric.name} ${escapeHelp(metric.help)}`)
    out.push(`# TYPE ${metric.name} ${metric.kind}`)
    for (const series of metric.series.values()) {
      if (metric.kind !== 'histogram') {
        out.push(`${metric.name}${labelText(metric.labels, series.labels)} ${series.value}`)
        continue
      }
      metric.buckets.forEach((le, i) => {
        out.push(
          `${metric.name}_bucket${labelText(metric.labels, series.labels, ['le', String(le)])} ${series.counts?.[i] ?? 0}`,
        )
      })
      out.push(
        `${metric.name}_bucket${labelText(metric.labels, series.labels, ['le', '+Inf'])} ${series.value}`,
      )
      out.push(`${metric.name}_sum${labelText(metric.labels, series.labels)} ${series.sum ?? 0}`)
      out.push(`${metric.name}_count${labelText(metric.labels, series.labels)} ${series.value}`)
    }
  }
  return out.length ? `${out.join('\n')}\n` : ''
}

/** Forgets every value (definitions stay). For tests. */
export function resetMetrics(): void {
  for (const metric of defined.values()) {
    metric.series.clear()
    metric.warned = false
  }
}
