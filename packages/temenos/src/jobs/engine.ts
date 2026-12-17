import { type Duration, toMilliseconds } from '../duration'
import { sanitizeError } from '../logger/redact'
import { ErrorTracker, type JobRetry, Queue, type QueueProvider } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import { traced } from '../tracing'

/** What a job does when `retry` is not given: 3 tries, 10 s then 20 s apart. */
export const DEFAULT_RETRY: JobRetry = { attempts: 3, backoff: 'exponential', delay: 10 }

export interface JobRetryOptions {
  /** Total tries, the first included. Default 3. */
  attempts?: number
  /** `'exponential'` (default) doubles the wait each time, `'fixed'` keeps it. */
  backoff?: 'fixed' | 'exponential'
  /** Wait before the first retry. Default `'10s'`. */
  delay?: Duration
}

export function resolveRetry(name: string, retry: JobRetryOptions | undefined): JobRetry {
  const attempts = retry?.attempts ?? DEFAULT_RETRY.attempts
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 100) {
    throw new RangeError(
      `job('${name}'): retry.attempts must be a whole number from 1 to 100, got ${attempts}.`,
    )
  }
  return {
    attempts,
    backoff: retry?.backoff ?? DEFAULT_RETRY.backoff,
    delay:
      retry?.delay === undefined
        ? DEFAULT_RETRY.delay
        : toMilliseconds(retry.delay, 'retry.delay') / 1000,
  }
}

export interface JobEntry {
  readonly name: string
  readonly handler: (payload: never) => unknown
  readonly retry: JobRetry
  /** The provider this job was handed to with `process`, so it is done once per provider. */
  boundTo: QueueProvider | undefined
}

interface Timer {
  readonly key: string | undefined
  readonly handle: ReturnType<typeof setTimeout>
}

/** Per-app job state. */
export interface JobsState {
  readonly jobs: Map<string, JobEntry>
  readonly inflight: Set<Promise<unknown>>
  readonly timers: Set<Timer>
  stopped: boolean
  warnedMemory: boolean
}

const states = new WeakMap<Registry, JobsState>()

export function jobsOf(registry: Registry): JobsState {
  let state = states.get(registry)
  if (!state) {
    state = {
      jobs: new Map(),
      inflight: new Set(),
      timers: new Set(),
      stopped: false,
      warnedMemory: false,
    }
    states.set(registry, state)
    const own = state
    // started again after a shutdown: the jobs are handed to the queue in use then
    registry.reopen.push(() => {
      own.stopped = false
      for (const entry of own.jobs.values()) entry.boundTo = undefined
    })
  }
  return state
}

/** Runs the handler of a job in a context of its own. Throws what the handler throws. */
export async function runJob(registry: Registry, entry: JobEntry, payload: unknown): Promise<void> {
  const log = registry.logger.child({ job: entry.name })
  try {
    await runBound(registry, {}, () =>
      traced(
        `job ${entry.name}`,
        { kind: 'consumer', attributes: { 'job.name': entry.name } },
        async () => {
          await (entry.handler as (payload: unknown) => unknown)(payload)
        },
        registry,
      ),
    )
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    log.error('job failed', { err })
    try {
      getProvider(registry, ErrorTracker)?.capture(sanitizeError(err), { job: entry.name })
    } catch (trackerError) {
      registry.logger.error('error tracker failed', { err: trackerError })
    }
    throw error
  }
}

/** Hands every registered job to the installed queue provider (once per provider). */
export async function bindJobs(registry: Registry): Promise<void> {
  const provider = getProvider(registry, Queue)
  if (!provider) return
  const state = jobsOf(registry)
  for (const entry of state.jobs.values()) {
    if (entry.boundTo === provider) continue
    entry.boundTo = provider
    await provider.process(entry.name, (payload) => runJob(registry, entry, payload), {
      retry: entry.retry,
    })
  }
}

const track = (state: JobsState, work: Promise<unknown>) => {
  state.inflight.add(work)
  void work.finally(() => state.inflight.delete(work))
}

/** Runs a job from memory with its retry policy: used when no queue provider is installed. */
export function addInMemory(
  registry: Registry,
  entry: JobEntry,
  payload: unknown,
  options: { at?: Date; delayMs: number; key?: string | undefined },
): void {
  const state = jobsOf(registry)
  if (!state.warnedMemory && process.env.NODE_ENV === 'production') {
    state.warnedMemory = true
    registry.logger.warn(
      'jobs run from memory only: one that has not run before a crash or restart is lost. Add a queue plugin (for example @temenosjs/pg-boss) to make jobs durable.',
    )
  }
  const attempt = (n: number, wait: number) => {
    const timer: Timer = {
      key: options.key,
      handle: setTimeout(() => {
        state.timers.delete(timer)
        track(
          state,
          runJob(registry, entry, payload).catch(() => {
            if (n >= entry.retry.attempts || state.stopped) return
            const next =
              entry.retry.delay * 1000 * (entry.retry.backoff === 'exponential' ? 2 ** (n - 1) : 1)
            attempt(n + 1, next)
          }),
        )
      }, wait),
    }
    timer.handle.unref?.()
    state.timers.add(timer)
  }
  const until = options.at ? Math.max(0, options.at.getTime() - Date.now()) : options.delayMs
  attempt(1, until)
}

export function cancelInMemory(registry: Registry, key: string): void {
  const state = jobsOf(registry)
  for (const timer of state.timers) {
    if (timer.key !== key) continue
    clearTimeout(timer.handle)
    state.timers.delete(timer)
  }
}

/** Waits until every job running from memory has finished (tests, shutdown). */
export async function settleJobs(registry: Registry): Promise<void> {
  const state = jobsOf(registry)
  while (state.inflight.size > 0) await Promise.allSettled([...state.inflight])
}

/** Stops waiting in-memory jobs and lets running ones finish. Part of shutdown. */
export async function stopJobs(registry: Registry): Promise<void> {
  const state = jobsOf(registry)
  state.stopped = true
  for (const timer of state.timers) clearTimeout(timer.handle)
  state.timers.clear()
  await settleJobs(registry)
}

/** Options of `enqueue` (what `queue.add` accepts). */
export interface EnqueueOptions {
  at?: Date | undefined
  delay?: Duration | undefined
  key?: string | undefined
}

/** Adds a job through the installed queue provider, or runs it from memory when there is none. */
export async function enqueue(
  registry: Registry,
  entry: JobEntry,
  payload: unknown,
  options: EnqueueOptions = {},
): Promise<void> {
  // the worker sees what a stored job would give it: plain JSON
  const data: unknown = JSON.parse(JSON.stringify(payload ?? null))
  const delayMs = options.delay === undefined ? 0 : toMilliseconds(options.delay, 'delay')
  const provider = getProvider(registry, Queue)
  if (!provider) {
    addInMemory(registry, entry, data, {
      delayMs,
      ...(options.at && { at: options.at }),
      key: options.key,
    })
    return
  }
  await bindJobs(registry)
  await provider.add(entry.name, data, {
    retry: entry.retry,
    ...(options.at && { at: options.at }),
    ...(!options.at && delayMs > 0 && { delay: delayMs / 1000 }),
    ...(options.key !== undefined && { key: options.key }),
  })
}

/** Registers a job the framework itself needs (no `.use()`), once per app. */
export async function builtinJob(
  registry: Registry,
  name: string,
  handler: (payload: never) => unknown,
  retry: JobRetry,
): Promise<JobEntry> {
  const state = jobsOf(registry)
  let entry = state.jobs.get(name)
  if (!entry) {
    entry = { name, handler, retry, boundTo: undefined }
    state.jobs.set(name, entry)
  }
  await bindJobs(registry)
  return entry
}
