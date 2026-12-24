import { getContext, type PendingEvent } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { eventsOf, JOB_EVENT, type Listener, startRelay, storeOf } from '../events/engine'
import { sanitizeError } from '../logger/redact'
import {
  ErrorTracker,
  type JobInspector,
  type JobRetry,
  type JobRun,
  type JobState,
  Queue,
  type QueueProvider,
  type StoredJob,
} from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import { serviceSecrets, signJobTenant, verifyJobTenant } from '../services/token'
import { TENANT_ID } from '../tenant/validate'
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

/** A job run from memory: what `background.*` and `/metrics` read of it. */
export interface MemoryJob {
  readonly id: string
  readonly job: string
  readonly key: string | undefined
  /** The stored data (the payload, with its tenant). */
  readonly payload: unknown
  readonly createdAt: Date
  /** Tries made so far. */
  attempts: number
  /** When the timer fires. */
  due: number
  startedAt?: Date
  finishedAt?: Date
  error?: string
}

interface Timer {
  readonly entry: JobEntry
  readonly item: MemoryJob
  readonly handle: ReturnType<typeof setTimeout>
}

/** Failed jobs kept in memory, all names together: enough to look at and run again. */
const KEEP_FAILED = 100
/** Minutes of counts kept in memory: a day. */
const KEEP_ENDED = 24 * 60

/** Per-app job state. */
export interface JobsState {
  readonly jobs: Map<string, JobEntry>
  readonly inflight: Set<Promise<unknown>>
  readonly timers: Set<Timer>
  /** Jobs running from memory now. */
  readonly running: Set<MemoryJob>
  /** Jobs run from memory that failed every try, oldest first (the last `KEEP_FAILED`). */
  readonly failed: { entry: JobEntry; item: MemoryJob }[]
  /** Jobs and crons run from memory that ended, by name and minute, for the last `KEEP_ENDED` minutes. */
  readonly ended: Map<string, Map<number, { done: number; failed: number }>>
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
      running: new Set(),
      failed: [],
      ended: new Map(),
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
/** The signature of the tenant, the job's name and the payload, when the system has a secret. */
export const JOB_SIGNATURE_KEY = '$temenosSig'
/** Names only the framework writes into a job's stored data: never taken from a payload. */
const RESERVED_KEYS: readonly string[] = [JOB_TENANT_KEY, WRAPPED_KEY, JOB_SIGNATURE_KEY]
/**
 * For the deploy that first signs job tenants: a time (ISO 8601, at most 31 days ahead) until which
 * jobs stored with a tenant but no signature (added by an older version) still run in that tenant.
 */
export const UNSIGNED_UNTIL = 'JOBS_UNSIGNED_TENANT_UNTIL'
const UNSIGNED_WINDOW_MS = 31 * 24 * 60 * 60 * 1000

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A payload without the names the framework keeps for itself. */
function withoutReserved(payload: unknown): unknown {
  if (!isPlainObject(payload) || !RESERVED_KEYS.some((key) => key in payload)) return payload
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !RESERVED_KEYS.includes(key)))
}

/**
 * The data a queue stores for a job: its payload, with the tenant of the caller when there is one.
 * The framework's own keys are removed from the payload first, so only the caller's context decides
 * the tenant. With a system secret (`SERVICE_SECRET`) the tenant is signed together with the job's
 * name and the payload.
 */
export function withJobTenant(
  payload: unknown,
  tenantId: string | null | undefined,
  job?: string,
): unknown {
  const clean = withoutReserved(payload)
  if (!tenantId) return clean
  const secret = job === undefined ? undefined : serviceSecrets()[0]
  const signature = secret
    ? { [JOB_SIGNATURE_KEY]: signJobTenant(job as string, tenantId, clean, secret) }
    : {}
  if (isPlainObject(clean)) return { ...clean, [JOB_TENANT_KEY]: tenantId, ...signature }
  return { [JOB_TENANT_KEY]: tenantId, [WRAPPED_KEY]: clean, ...signature }
}

/**
 * Splits stored job data back into the payload the handler gets and the tenant stored with it. The
 * tenant is as stored, not checked: `openJob` is what decides whether a job may run in it.
 */
export function readJobTenant(stored: unknown): {
  payload: unknown
  tenantId: string | null
  signature?: string
} {
  if (!isPlainObject(stored) || !(JOB_TENANT_KEY in stored)) {
    return { payload: stored, tenantId: null }
  }
  const { [JOB_TENANT_KEY]: tenantId, [JOB_SIGNATURE_KEY]: signature, ...rest } = stored
  const payload = WRAPPED_KEY in rest && Object.keys(rest).length === 1 ? rest[WRAPPED_KEY] : rest
  return {
    payload,
    // a stored tenant that is not a string is no valid id, so `openJob` refuses it
    tenantId: typeof tenantId === 'string' ? tenantId : '',
    ...(typeof signature === 'string' && { signature }),
  }
}

/** Thrown for a stored job whose tenant cannot be trusted: its handler does not run. */
export class JobTenantError extends Error {
  constructor(job: string, reason: string) {
    super(`job '${job}' was not run: ${reason}`)
    this.name = 'JobTenantError'
  }
}

/** Whether jobs stored with a tenant and no signature still run in it (see `UNSIGNED_UNTIL`). */
function unsignedAccepted(job: string): boolean {
  const raw = process.env[UNSIGNED_UNTIL]?.trim()
  if (!raw) return false
  const until = Date.parse(raw)
  if (Number.isNaN(until)) {
    throw new JobTenantError(
      job,
      `${UNSIGNED_UNTIL} is not a date. Give an ISO 8601 time such as 2027-01-31T00:00:00Z, or remove it.`,
    )
  }
  const now = Date.now()
  if (until - now > UNSIGNED_WINDOW_MS) {
    throw new JobTenantError(
      job,
      `${UNSIGNED_UNTIL} may be at most 31 days ahead: it is for the jobs an older version left in the queue, not a permanent setting.`,
    )
  }
  return now < until
}

/**
 * The payload and tenant a stored job runs with, once the tenant is checked: it must be a valid
 * tenant id, and with a system secret (`SERVICE_SECRET`) it must be signed for this job and
 * payload. Throws `JobTenantError` otherwise, so the job fails instead of running in a tenant that
 * anyone able to write to the queue could have named. A job stored with no tenant runs with none.
 */
export function openJob(
  registry: Registry,
  job: string,
  stored: unknown,
): { payload: unknown; tenantId: string | null } {
  const { payload, tenantId, signature } = readJobTenant(stored)
  if (tenantId === null) return { payload, tenantId }
  if (!TENANT_ID.test(tenantId)) {
    throw new JobTenantError(job, 'the tenant stored with it is not a valid tenant id')
  }
  const secrets = serviceSecrets()
  if (secrets.length === 0) return { payload, tenantId }
  if (signature !== undefined) {
    if (verifyJobTenant(job, tenantId, payload, signature, secrets)) return { payload, tenantId }
    throw new JobTenantError(
      job,
      'the signature of its tenant does not match the job, the tenant and the payload (SERVICE_SECRET)',
    )
  }
  if (unsignedAccepted(job)) {
    registry.logger.warn(
      `a job ran in a tenant that is not signed, because ${UNSIGNED_UNTIL} still allows it`,
      { job, tenantId },
    )
    return { payload, tenantId }
  }
  throw new JobTenantError(
    job,
    `its tenant is not signed by this system (SERVICE_SECRET). Jobs added by a version that did not sign yet can be let through for a while with ${UNSIGNED_UNTIL}=<ISO time, at most 31 days ahead>.`,
  )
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
  let opened: { payload: unknown; tenantId: string | null }
  try {
    opened = openJob(registry, entry.name, stored)
  } catch (error) {
    // neither the handler nor `onFailure` runs: both would act on data that cannot be trusted
    jobFinished(registry, entry.name, 'failed', undefined)
    log.error('job refused', { err: error })
    if (run?.gaveUp) return
    throw error
  }
  const { payload, tenantId } = opened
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
    await runBound(registry, { tenantId, work: `job ${entry.name}` }, () =>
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
    await runBound(registry, { tenantId, work: `job ${entry.name}` }, async () => {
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
  const now = Date.now()
  arm(registry, entry, {
    id: crypto.randomUUID(),
    job: entry.name,
    key: options.key,
    payload,
    createdAt: new Date(now),
    attempts: 0,
    due: options.at ? Math.max(now, options.at.getTime()) : now + options.delayMs,
  })
}

/** Counts a job or cron run from memory that ended, for `JobInspector.history`. */
export function countEnd(registry: Registry, name: string, outcome: 'done' | 'failed'): void {
  const { ended } = jobsOf(registry)
  const minute = Math.floor(Date.now() / 60_000)
  const minutes = ended.get(name) ?? new Map<number, { done: number; failed: number }>()
  ended.set(name, minutes)
  const counts = minutes.get(minute) ?? { done: 0, failed: 0 }
  counts[outcome]++
  minutes.set(minute, counts)
  // the oldest come first
  for (const old of minutes.keys()) {
    if (old > minute - KEEP_ENDED) break
    minutes.delete(old)
  }
}

/** Runs a job from memory when it is due, then again after a failure while it has tries left. */
function arm(registry: Registry, entry: JobEntry, item: MemoryJob, tries = 0): void {
  const state = jobsOf(registry)
  const timer: Timer = {
    entry,
    item,
    handle: setTimeout(
      () => {
        state.timers.delete(timer)
        const n = tries + 1
        item.attempts++
        item.startedAt = new Date()
        state.running.add(item)
        track(
          state,
          runJob(registry, entry, item.payload, { attempt: n })
            .then(() => countEnd(registry, entry.name, 'done'))
            .catch((error: unknown) => {
              item.error = error instanceof Error ? error.message : String(error)
              if (state.stopped) return
              if (n >= entry.retry.attempts) {
                item.finishedAt = new Date()
                countEnd(registry, entry.name, 'failed')
                state.failed.push({ entry, item })
                if (state.failed.length > KEEP_FAILED) state.failed.shift()
                return
              }
              const wait =
                entry.retry.delay *
                1000 *
                (entry.retry.backoff === 'exponential' ? 2 ** (n - 1) : 1)
              item.due = Date.now() + wait
              arm(registry, entry, item, n)
            })
            .finally(() => state.running.delete(item)),
        )
      },
      Math.max(0, item.due - Date.now()),
    ),
  }
  timer.handle.unref?.()
  state.timers.add(timer)
}

/** The jobs that wait, run or failed in this process, as a queue plugin would show its own. */
export function memoryInspector(registry: Registry): JobInspector {
  const state = jobsOf(registry)
  const seen = (item: MemoryJob, at: JobState): StoredJob => ({
    id: item.id,
    job: item.job,
    state: at,
    payload: item.payload,
    attempts: item.attempts,
    ...(item.key !== undefined && { key: item.key }),
    createdAt: item.createdAt,
    ...(at === 'delayed' && { runAt: new Date(item.due) }),
    ...(item.startedAt && { startedAt: item.startedAt }),
    ...(item.finishedAt && { finishedAt: item.finishedAt }),
    ...(item.error !== undefined && { error: item.error }),
  })
  const all = (): StoredJob[] => {
    const now = Date.now()
    return [
      ...[...state.timers].map(({ item }) => seen(item, item.due > now ? 'delayed' : 'waiting')),
      ...[...state.running].map((item) => seen(item, 'active')),
      ...state.failed.map(({ item }) => seen(item, 'failed')),
    ]
  }
  const order: Record<JobState, (job: StoredJob) => number> = {
    waiting: (job) => job.createdAt.getTime(),
    delayed: (job) => job.runAt?.getTime() ?? 0,
    active: (job) => job.startedAt?.getTime() ?? 0,
    failed: (job) => -(job.finishedAt?.getTime() ?? 0),
    done: () => 0,
  }
  const takeTimer = (job: string, id: string): Timer | undefined => {
    for (const timer of state.timers) {
      if (timer.item.id !== id || timer.item.job !== job) continue
      clearTimeout(timer.handle)
      state.timers.delete(timer)
      return timer
    }
    return undefined
  }
  const takeFailed = (job: string, id: string) => {
    const at = state.failed.findIndex(({ item }) => item.id === id && item.job === job)
    return at === -1 ? undefined : state.failed.splice(at, 1)[0]
  }
  return {
    async list({ job, state: wanted, limit, offset = 0 }) {
      return all()
        .filter((found) => found.job === job && found.state === wanted)
        .sort((a, b) => order[wanted](a) - order[wanted](b))
        .slice(offset, offset + limit)
    },
    async history(job, { since, minutes }) {
      return [...(state.ended.get(job) ?? [])]
        .map(([minute, counts]) => ({
          at: new Date(Math.floor(minute / minutes) * minutes * 60_000),
          ...counts,
        }))
        .filter(({ at }) => at >= since)
    },
    async get(job, id) {
      return all().find((found) => found.job === job && found.id === id)
    },
    async retry(job, id) {
      const failed = takeFailed(job, id)
      if (failed) {
        const { finishedAt: _finished, ...item } = failed.item
        arm(registry, failed.entry, { ...item, due: Date.now() })
        return true
      }
      const waiting = [...state.timers].find((t) => t.item.id === id && t.item.job === job)
      if (!waiting || waiting.item.due <= Date.now()) return false
      const timer = takeTimer(job, id) as Timer
      timer.item.due = Date.now()
      arm(registry, timer.entry, timer.item, timer.item.attempts % timer.entry.retry.attempts)
      return true
    },
    async remove(job, id) {
      return takeTimer(job, id) !== undefined || takeFailed(job, id) !== undefined
    },
  }
}

export function cancelInMemory(registry: Registry, key: string): void {
  const state = jobsOf(registry)
  for (const timer of state.timers) {
    if (timer.item.key !== key) continue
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
    entry.name,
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
