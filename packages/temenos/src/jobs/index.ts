import { Elysia } from 'elysia'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { Queue } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, registryOf } from '../plugins/registry'
import {
  addInMemory,
  bindJobs,
  cancelInMemory,
  type JobEntry,
  type JobRetryOptions,
  jobsOf,
  resolveRetry,
} from './engine'

export { type CronDefinition, type CronOptions, cron } from './cron'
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
export interface JobOptions {
  /** What happens when the handler throws. Default: 3 tries, 10 s then 20 s apart. */
  retry?: JobRetryOptions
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
 *   { retry: { attempts: 3, backoff: 'exponential', delay: '1m' } },
 * )
 * await queue.add(sendReminder, { loanId }, { at: dueDate, key: `reminder:${loanId}` })
 */
export function job<Payload>(
  name: string,
  handler: (payload: Payload) => unknown,
  options: JobOptions = {},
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
      Object.assign({ name, handler, retry, boundTo: undefined }, { token }) as JobEntry,
    )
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
 * `add` is not part of your database transaction: a job added inside `transaction()` can run
 * before the transaction commits. To start work after a commit, `emit()` an event and call
 * `queue.add` from its listener.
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
    await provider.add(definition.jobName, data, {
      retry: entry.retry,
      ...(options.at && { at: options.at }),
      ...(!options.at && delayMs > 0 && { delay: delayMs / 1000 }),
      ...(options.key !== undefined && { key: options.key }),
    })
  },

  /** Removes the waiting jobs added with this key. A job that already started is not stopped. */
  async cancel(key: string): Promise<void> {
    const registry = context('queue.cancel')
    const provider = getProvider(registry, Queue)
    if (provider) await provider.cancel(key)
    else cancelInMemory(registry, key)
  },
}
