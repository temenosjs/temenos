import { Elysia } from 'elysia'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { Queue } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, registryOf } from '../plugins/registry'
import {
  bindJobs,
  cancelInMemory,
  deferJob,
  enqueue,
  type JobEntry,
  type JobRetryOptions,
  jobsOf,
  listenForDeferredJobs,
  resolveRetry,
} from './engine'

export { type CronDefinition, type CronOptions, type CronRun, cron } from './cron'
export type { JobRetryOptions } from './engine'
export { settleJobs, stopJobs } from './engine'

let jobId = 0
const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
declare const payloadType: unique symbol

/** What `job()` returns: add it with `.use()`, and pass it to `queue.add()`. */
export interface JobDefinition<Payload = unknown> {
  readonly jobName: string
  /** Type only: the payload `queue.add` expects. */
  readonly [payloadType]?: Payload
}

/** Options of `job`. */
export interface JobOptions<Payload = unknown> {
  /** What happens when the handler throws. Default: 3 tries, 10 s then 20 s apart. */
  retry?: JobRetryOptions
  /**
   * Runs once when the last try has failed, with the payload and the last error, in the tenant the
   * job was added in; then the queue records the job as failed. Use it to mark the work as failed
   * for good or tell someone. An error it throws is logged. Needs a queue plugin that reports which
   * try it runs (the official ones do); without a queue plugin it runs from memory too.
   */
  onFailure?: (payload: Payload, error: Error) => unknown
}

/**
 * Declares background work. The handler runs on a queue worker, never inside a request, and is
 * retried when it throws. Add the result with `.use()` (in the module's service file or in
 * `app.ts`), and start it with `queue.add()`.
 *
 * Delivery is **at least once**: a job can run again after a crash, so make the handler safe to
 * repeat. The payload is JSON.
 *
 * @example
 * import { job, queue } from 'temenos'
 *
 * export const sendReminder = job(
 *   'send-reminder',
 *   async (p: { loanId: string }) => { ... },
 *   {
 *     retry: { attempts: 3, backoff: 'exponential', delay: '1m' },
 *     onFailure: (p, error) => loanService.markReminderFailed(p.loanId, error.message),
 *   },
 * )
 * await queue.add(sendReminder, { loanId }, { at: dueDate, key: `reminder:${loanId}` })
 */
export function job<Payload>(
  name: string,
  handler: (payload: Payload) => unknown,
  options: JobOptions<Payload> = {},
) {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `job('${name}'): the name must be lower-case words joined by dots or dashes, such as 'send-reminder'.`,
    )
  }
  const retry = resolveRetry(name, options.retry)
  const token = {}
  const start = async (registry: Registry | undefined) => {
    if (!registry) return
    const state = jobsOf(registry)
    const existing = state.jobs.get(name)
    if (existing) {
      if ((existing as JobEntry & { token?: object }).token === token) return
      throw new TemenosConfigError(
        `Two jobs are named '${name}'. Job names must be unique in an app.`,
      )
    }
    state.jobs.set(
      name,
      Object.assign(
        { name, handler, retry, onFailure: options.onFailure, boundTo: undefined },
        { token },
      ) as JobEntry,
    )
    // a job added inside transaction() waits in the outbox: any instance's relay can hand it over
    listenForDeferredJobs(registry)
    // the queue plugin starts first when it was added first; wait for plugins already starting
    await registry.startQueue.catch(() => undefined)
    await bindJobs(registry)
  }
  const plugin = new Elysia({ name: `temenos-job:${name}#${++jobId}` })
    .onRequest(() => start(currentRegistry()))
    .onStart((app) => start(registryOf(app)))
  return Object.assign(plugin, { jobName: name }) as typeof plugin & JobDefinition<Payload>
}

/** Options of `queue.add`. */
export interface QueueAddOptions {
  /** Run at this time (or as soon as possible when it has passed). */
  at?: Date
  /** Run after this long. Ignored when `at` is given. */
  delay?: Duration
  /** Names the job so `queue.cancel(key)` can remove it while it waits. */
  key?: string
}

function context(what: string): Registry {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `${what} was called outside a request or job run of an app. Call it from a route handler, a service called by one, a listener or a job.`,
    )
  }
  return registry
}

/**
 * Starts and cancels background jobs through the installed `Queue` provider (pg-boss, BullMQ).
 * With no provider, jobs run from memory in this process: fine for tests and prototypes, but not
 * durable (a production warning is logged once).
 *
 * Inside `transaction()`, with an outbox table (`outboxTable()` from `@temenosjs/drizzle`), `add`
 * is part of the transaction (ADR-154): the job is written with the data, added to the queue once
 * the transaction commits, and dropped if it rolls back. If the queue is down then (Redis), the
 * outbox keeps trying until it takes the job, so a commit never loses one. Outside a transaction,
 * or with no outbox table, the job is added at once, and an error reaches the caller.
 */
export const queue = {
  /**
   * Adds a job to run once, now or later.
   *
   * @example
   * await queue.add(sendReminder, { loanId }, { at: dueDate, key: `reminder:${loanId}` })
   */
  async add<Payload>(
    definition: JobDefinition<Payload>,
    payload: Payload,
    options: QueueAddOptions = {},
  ): Promise<void> {
    const registry = context(`queue.add(${definition.jobName})`)
    const entry = jobsOf(registry).jobs.get(definition.jobName)
    if (!entry) {
      throw new TemenosConfigError(
        `queue.add(${definition.jobName}): this job is not registered in the app. Add it with .use(${definition.jobName.replace(/-./g, (m) => (m[1] as string).toUpperCase())}).`,
      )
    }
    if (deferJob(registry, entry, payload, options)) return
    await enqueue(registry, entry, payload, options)
  },

  /** Removes the waiting jobs added with this key. A job that already started is not stopped. */
  async cancel(key: string): Promise<void> {
    const registry = context('queue.cancel')
    const provider = getProvider(registry, Queue)
    if (provider) await provider.cancel(key)
    else cancelInMemory(registry, key)
  },
}
