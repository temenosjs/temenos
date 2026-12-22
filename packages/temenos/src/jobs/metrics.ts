import { databaseTimeout } from '../database/metrics'
import {
  type HistogramSeries,
  header,
  histogramLines,
  labelsText,
  newHistogram,
  observe,
} from '../metrics/text'
import { type JobDepth, Queue } from '../plugins/contracts'
import { getProvider, type Registry, withinTime } from '../plugins/registry'
import { jobsOf } from './engine'

/**
 * The job lines of `/metrics` (ADR-132): runs on this instance by outcome and how long they took,
 * and, from the queue, how many jobs of each name wait, are delayed, run or failed.
 */

/** Seconds, from 10 ms to 10 minutes: jobs run longer than requests. */
const DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600]
/** How long `/metrics` waits for one queue's figures, as for the broker's (ADR-130). */
export const DEPTH_TIMEOUT_MS = 2_000

interface JobFigures {
  readonly handled: Map<string, number>
  readonly durations: Map<string, HistogramSeries>
  /** Job names whose depth could not be read, so the warning is logged once. */
  readonly failing: Set<string>
}

const figures = new WeakMap<Registry, JobFigures>()

function figuresOf(registry: Registry): JobFigures {
  let found = figures.get(registry)
  if (!found) {
    found = { handled: new Map(), durations: new Map(), failing: new Set() }
    figures.set(registry, found)
  }
  return found
}

/** Records one run of a job on this instance; a database timeout it threw is counted too. */
export function jobFinished(
  registry: Registry,
  job: string,
  outcome: 'ok' | 'failed',
  /** How long the handler ran; `undefined` when it never ran (the queue gave up, ADR-142). */
  seconds: number | undefined,
  error?: unknown,
): void {
  const state = figuresOf(registry)
  const key = `${job}\u0000${outcome}`
  state.handled.set(key, (state.handled.get(key) ?? 0) + 1)
  if (seconds === undefined) return
  let series = state.durations.get(job)
  if (!series) {
    series = newHistogram(DURATION_BUCKETS)
    state.durations.set(job, series)
  }
  observe(series, DURATION_BUCKETS, seconds)
  if (outcome === 'failed') databaseTimeout(registry, error)
}

/** What memory holds when no queue plugin is installed: this instance is the whole queue. */
export function memoryDepth(registry: Registry, job: string): JobDepth {
  const state = jobsOf(registry)
  const now = Date.now()
  let waiting = 0
  let delayed = 0
  let oldest: number | null = null
  for (const { item } of state.timers) {
    if (item.job !== job) continue
    if (item.due > now) {
      delayed++
      continue
    }
    waiting++
    oldest = oldest === null ? item.due : Math.min(oldest, item.due)
  }
  return {
    waiting,
    delayed,
    active: [...state.running].filter((item) => item.job === job).length,
    failed: state.failed.filter(({ item }) => item.job === job).length,
    oldestAt: oldest === null ? null : new Date(oldest),
  }
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

export async function renderJobMetrics(registry: Registry): Promise<string> {
  const state = jobsOf(registry)
  const mine = figuresOf(registry)
  if (state.jobs.size === 0 && mine.handled.size === 0) return ''
  const provider = getProvider(registry, Queue)
  const names = [...state.jobs.keys()].sort()
  // every queue is asked at once, each within a time limit: a queue that hangs leaves its lines out
  const depths = await Promise.all(
    names.map(async (job): Promise<[string, JobDepth | undefined]> => {
      if (!provider) return [job, memoryDepth(registry, job)]
      if (!provider.depth) return [job, undefined]
      try {
        const depth = await withinTime(
          Promise.resolve().then(() => provider.depth?.(job)),
          DEPTH_TIMEOUT_MS,
          `the depth of the '${job}' queue`,
        )
        if (mine.failing.delete(job))
          registry.logger.info(`/metrics reads the '${job}' queue again`)
        return [job, depth]
      } catch (error) {
        if (!mine.failing.has(job)) {
          mine.failing.add(job)
          registry.logger.warn(
            `/metrics leaves out the '${job}' queue until it can be read again`,
            {
              err: error,
            },
          )
        }
        return [job, undefined]
      }
    }),
  )

  const out: string[] = []
  const gauge = (
    name: string,
    help: string,
    pick: (depth: JobDepth) => number | undefined,
  ): void => {
    const lines: string[] = []
    for (const [job, depth] of depths) {
      const value = depth ? pick(depth) : undefined
      if (isCount(value)) lines.push(`${name}${labelsText([['queue', job]])} ${value}`)
    }
    if (lines.length === 0) return
    out.push(...header(name, 'gauge', help), ...lines)
  }
  const queueWide = ' Read from the queue, so every instance shows the same figure.'
  gauge(
    'temenos_jobs_waiting',
    `Jobs due now that no worker has taken yet, by queue (one per job name).${queueWide}`,
    (d) => d.waiting,
  )
  gauge(
    'temenos_jobs_delayed',
    `Jobs waiting for a time still ahead (and retries waiting their turn), by queue (one per job name).${queueWide}`,
    (d) => d.delayed,
  )
  gauge(
    'temenos_jobs_active',
    `Jobs running now, by queue (one per job name).${queueWide}`,
    (d) => d.active,
  )
  gauge(
    'temenos_jobs_failed',
    `Jobs that failed every try and are still kept by the queue, by queue (one per job name).${queueWide}`,
    (d) => d.failed,
  )
  const now = Date.now()
  gauge(
    'temenos_jobs_lag_seconds',
    `Age of the oldest job due and not taken yet, by queue (0 when none waits).${queueWide}`,
    (d) =>
      d.oldestAt === undefined
        ? undefined
        : d.oldestAt === null
          ? 0
          : Math.max(0, (now - d.oldestAt.getTime()) / 1000),
  )

  if (mine.handled.size > 0) {
    out.push(
      ...header(
        'temenos_jobs_handled_total',
        'counter',
        'Job runs on this instance, by queue (job name) and outcome (ok, failed). A failed run may be retried.',
      ),
    )
    for (const [key, n] of [...mine.handled].sort(([a], [b]) => a.localeCompare(b))) {
      const [job = '', outcome = ''] = key.split('\u0000')
      out.push(
        `temenos_jobs_handled_total${labelsText([
          ['queue', job],
          ['outcome', outcome],
        ])} ${n}`,
      )
    }
    out.push(
      ...header(
        'temenos_job_duration_seconds',
        'histogram',
        'How long job runs on this instance took, by queue (one per job name).',
      ),
    )
    for (const [job, series] of [...mine.durations].sort(([a], [b]) => a.localeCompare(b))) {
      out.push(
        ...histogramLines('temenos_job_duration_seconds', DURATION_BUCKETS, series, [
          ['queue', job],
        ]),
      )
    }
  }
  return out.length > 0 ? `${out.join('\n')}\n` : ''
}
