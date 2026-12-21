import { getContext, type PendingEvent } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { eventsOf, JOB_EVENT, type Listener, startRelay, storeOf } from '../events/engine'
import { sanitizeError } from '../logger/redact'
import {
  ErrorTracker,
  type JobRetry,
  type JobRun,
  Queue,
  type QueueProvider,
} from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import { traced } from '../tracing'
import { jobFinished } from './metrics'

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
  /** Runs once when the last try failed (`job(..., { onFailure })`, ADR-137). */
  readonly onFailure?: ((payload: never, error: Error) => unknown) | undefined
  /** The provider this job was handed to with `process`, so it is done once per provider. */
  boundTo: QueueProvider | undefined
}

interface Timer {
  readonly key: string | undefined
  readonly handle: ReturnType<typeof setTimeout>
  /** The job it runs and when, for `/metrics`. */
  readonly job: string
  readonly due: number
}

/** Per-app job state. */
export interface JobsState {
  readonly jobs: Map<string, JobEntry>
  readonly inflight: Set<Promise<unknown>>
  readonly timers: Set<Timer>
  /** Jobs running from memory now, by name. */
  readonly running: Map<string, number>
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
      running: new Map(),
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

/**
 * The key a job's stored data keeps the tenant it was added in under (ADR-130). An object payload
 * gets the key beside its own fields, so an instance still on an older version runs the job as
 * before; any other payload is wrapped. Added only when there is a tenant to keep.
 */
export const JOB_TENANT_KEY = '$temenosTenant'
const WRAPPED_KEY = '$temenosPayload'

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The data a queue stores for a job: its payload, with the tenant of the caller when there is one. */
export function withJobTenant(payload: unknown, tenantId: string | null | undefined): unknown {
  if (!tenantId) return payload
  if (isPlainObject(payload) && !(WRAPPED_KEY in payload)) {
    return { ...payload, [JOB_TENANT_KEY]: tenantId }
  }
  return { [JOB_TENANT_KEY]: tenantId, [WRAPPED_KEY]: payload }
}

/** Splits stored job data back into the payload the handler gets and the tenant it runs in. */
export function readJobTenant(stored: unknown): { payload: unknown; tenantId: string | null } {
  if (!isPlainObject(stored) || typeof stored[JOB_TENANT_KEY] !== 'string') {
    return { payload: stored, tenantId: null }
  }
  const { [JOB_TENANT_KEY]: tenantId, ...rest } = stored
  if (WRAPPED_KEY in rest && Object.keys(rest).length === 1) {
    return { payload: rest[WRAPPED_KEY], tenantId: tenantId as string }
  }
  return { payload: rest, tenantId: tenantId as string }
}

/**
 * Runs the handler of a job in a context of its own, in the tenant the job was added in. Throws what
 * the handler throws. When `run` says this was the last try, the job's `onFailure` runs first.
 */
export async function runJob(
  registry: Registry,
  entry: JobEntry,
  stored: unknown,
  run?: JobRun,
): Promise<void> {
  const log = registry.logger.child({ job: entry.name })
  const { payload, tenantId } = readJobTenant(stored)
  if (run?.gaveUp) {
    // the queue failed the job without running it (ADR-142): nothing to run, only the last word
    jobFinished(registry, entry.name, 'failed', undefined)
    log.error('job failed', { err: run.gaveUp })
    if (entry.onFailure)
      await failedForGood(registry, entry, payload, tenantId, run.gaveUp, run.attempt)
    else log.warn('job failed for good', { attempts: run.attempt, err: run.gaveUp })
    return
  }
  const started = performance.now()
  try {
    await runBound(registry, { tenantId }, () =>
      traced(
        `job ${entry.name}`,
        { kind: 'consumer', attributes: { 'job.name': entry.name } },
        async () => {
          await (entry.handler as (payload: unknown) => unknown)(payload)
        },
        registry,
      ),
    )
    jobFinished(registry, entry.name, 'ok', (performance.now() - started) / 1000)
  } catch (error) {
    jobFinished(registry, entry.name, 'failed', (performance.now() - started) / 1000, error)
    const err = error instanceof Error ? error : new Error(String(error))
    log.error('job failed', { err })
    try {
      getProvider(registry, ErrorTracker)?.capture(sanitizeError(err), { job: entry.name })
    } catch (trackerError) {
      registry.logger.error('error tracker failed', { err: trackerError })
    }
    if (entry.onFailure && run && run.attempt >= entry.retry.attempts) {
      await failedForGood(registry, entry, payload, tenantId, err, run.attempt)
    }
    throw error
  }
}

/** Runs a job's `onFailure` after its last try, in the job's tenant. Its own error is logged, never thrown. */
async function failedForGood(
  registry: Registry,
  entry: JobEntry,
  payload: unknown,
  tenantId: string | null,
  error: Error,
  attempts: number,
): Promise<void> {
  const log = registry.logger.child({ job: entry.name })
  log.warn('job failed for good', { attempts, err: error })
  try {
    await runBound(registry, { tenantId }, async () => {
      await (entry.onFailure as (payload: unknown, error: Error) => unknown)(payload, error)
    })
  } catch (hookError) {
    log.error('job onFailure failed', { err: hookError })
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
    await provider.process(entry.name, (payload, run) => runJob(registry, entry, payload, run), {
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
      job: entry.name,
      due: Date.now() + wait,
      handle: setTimeout(() => {
        state.timers.delete(timer)
        const running = runJob(registry, entry, payload, { attempt: n })
        state.running.set(entry.name, (state.running.get(entry.name) ?? 0) + 1)
        void running
          .catch(() => undefined)
          .finally(() => state.running.set(entry.name, (state.running.get(entry.name) ?? 1) - 1))
        track(
          state,
          running.catch(() => {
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
  // the worker sees what a stored job would give it: plain JSON, run in the caller's tenant (ADR-130)
  const data: unknown = withJobTenant(
    JSON.parse(JSON.stringify(payload ?? null)),
    getContext()?.tenantId,
  )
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

/** What the outbox keeps of a job added inside `transaction()`. */
interface DeferredJob {
  job: string
  payload: unknown
  /** ISO time: `at`, or the time `delay` pointed at when the job was added. */
  at?: string
  key?: string
}

/**
 * Lets the outbox hand jobs added inside `transaction()` to the queue (ADR-154). Registered with
 * the first job of an app, so every instance's relay picks up a job left behind by a crash. Like a
 * message for the broker, it is never given up on: retried until the queue takes it.
 */
export function listenForDeferredJobs(registry: Registry): void {
  const events = eventsOf(registry)
  if (events.listeners.has(JOB_EVENT)) return
  const listener: Listener = {
    key: 'queue.add',
    persistent: true,
    handler: (async (deferred: DeferredJob) => {
      const entry = jobsOf(registry).jobs.get(deferred.job)
      // a rolling deploy: an instance that does not know the job yet leaves it to one that does
      if (!entry) throw new Error(`job '${deferred.job}' is not registered in this instance`)
      await enqueue(registry, entry, deferred.payload, {
        ...(deferred.at && { at: new Date(deferred.at) }),
        ...(deferred.key !== undefined && { key: deferred.key }),
      })
    }) as Listener['handler'],
  }
  events.listeners.set(JOB_EVENT, [listener])
  startRelay(registry)
}

/**
 * Inside `transaction()` with a durable outbox: keeps the job in the outbox, written with the
 * transaction's data and added to the queue after it commits (ADR-154). Returns false when the job
 * must be added now (outside a transaction, or no outbox table).
 */
export function deferJob(
  registry: Registry,
  entry: JobEntry,
  payload: unknown,
  options: EnqueueOptions,
): boolean {
  const context = getContext()
  if (!context?.outbox || !storeOf(registry)) return false
  const at =
    options.at ??
    (options.delay === undefined
      ? undefined
      : new Date(Date.now() + toMilliseconds(options.delay, 'delay')))
  const deferred: DeferredJob = {
    job: entry.name,
    payload: JSON.parse(JSON.stringify(payload ?? null)),
    ...(at && { at: at.toISOString() }),
    ...(options.key !== undefined && { key: options.key }),
  }
  const pending: PendingEvent = {
    id: crypto.randomUUID(),
    name: JOB_EVENT,
    payload: deferred,
    requestId: context.requestId,
    userId: context.user?.id ?? null,
    // the job runs in the tenant it was added in (ADR-130)
    tenantId: context.tenantId ?? null,
  }
  listenForDeferredJobs(registry)
  context.outbox.push(pending)
  return true
}
