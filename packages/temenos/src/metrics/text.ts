/** Small pieces shared by the framework's own `/metrics` sections (Prometheus text format 0.0.4). */

export const escapeLabel = (value: string) =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')

/** `{a="1",b="2"}`, or nothing without labels. */
export const labelsText = (pairs: ReadonlyArray<readonly [string, string]>) =>
  pairs.length ? `{${pairs.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',')}}` : ''

/** One histogram series: counts per bucket (not cumulative), sum and count. */
export interface HistogramSeries {
  readonly counts: number[]
  sum: number
  count: number
}

export const newHistogram = (buckets: readonly number[]): HistogramSeries => ({
  counts: buckets.map(() => 0),
  sum: 0,
  count: 0,
})

export function observe(
  series: HistogramSeries,
  buckets: readonly number[],
  seconds: number,
): void {
  const i = buckets.findIndex((le) => seconds <= le)
  if (i >= 0) series.counts[i] = (series.counts[i] ?? 0) + 1
  series.sum += seconds
  series.count++
}

/** The `_bucket`, `_sum` and `_count` lines of one series. */
export function histogramLines(
  name: string,
  buckets: readonly number[],
  series: HistogramSeries,
  labels: ReadonlyArray<readonly [string, string]> = [],
): string[] {
  const out: string[] = []
  let cumulative = 0
  buckets.forEach((le, i) => {
    cumulative += series.counts[i] ?? 0
    out.push(`${name}_bucket${labelsText([...labels, ['le', String(le)]])} ${cumulative}`)
  })
  out.push(`${name}_bucket${labelsText([...labels, ['le', '+Inf']])} ${series.count}`)
  out.push(`${name}_sum${labelsText(labels)} ${series.sum}`)
  out.push(`${name}_count${labelsText(labels)} ${series.count}`)
  return out
}

/** `# HELP` and `# TYPE` lines. */
export const header = (name: string, type: 'counter' | 'gauge' | 'histogram', help: string) => [
  `# HELP ${name} ${help}`,
  `# TYPE ${name} ${type}`,
]
