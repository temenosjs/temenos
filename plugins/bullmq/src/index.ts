import { Queue as BullQueue, Worker } from 'bullmq'
import IORedis from 'ioredis'
import { definePlugin, type JobRetry, Queue, t } from 'temenos'

/** Options of `bullmq()`. */
export interface BullMqOptions {
  /** The Redis connection string. Default: the `REDIS_URL` variable. */
  url?: string
  /** Put before every key BullMQ writes, to share one Redis between apps. Default `'bull'`. */
  prefix?: string
  /** Jobs one worker runs at the same time, per job name. Default 5. */
  concurrency?: number
  /**
   * `false`: this app adds jobs but never runs them, so another app (a worker) does the work. The
   * jobs must still be added with `.use()`. Default `true`.
   */
  process?: boolean
}

interface Booted {
  connection: IORedis
  queues: Map<string, BullQueue>
  workers: Worker[]
}

/** The BullMQ state of each app. */
const booted = new WeakMap<object, Booted>()

/** Jobs are stored as `{ payload }` so a payload may be any JSON value, not only an object. */
interface Stored {
  payload: unknown
}

/**
 * A BullMQ job id from a job's `key`. Ids may not be integers or contain `:`, so every id gets a
 * `k-` prefix and a colon is written as `%3A`.
 */
const idOf = (key: string) => `k-${key.replaceAll('%', '%25').replaceAll(':', '%3A')}`

/**
 * Runs `job()`s on a Redis-backed queue (BullMQ): durable, retried, delayed, and shared by every
 * instance of the app. Add it before the modules that define jobs.
 *
 * BullMQ opens its own Redis connections (it needs blocking ones), so it does not share the
 * `redis()` cache plugin's. With `process: false` the app adds jobs and runs none of them, so a
 * separate worker app (with the same jobs and `process` left on) does the work. A job's `key` is
 * its id: while a job with that key exists (waiting, delayed
 * or running) another `queue.add` with the same key is ignored, and `queue.cancel(key)` removes it.
 *
 * @example
 * // src/app.ts
 * import { bullmq } from '@temenosjs/bullmq'
 *
 * export const app = createApp().use(bullmq()).use(loanModule) // REDIS_URL
 */
export const bullmq = definePlugin({
  name: 'bullmq',
  temenos: '^1',
  provides: Queue,
  options: t.Object({
    url: t.Optional(t.String({ minLength: 1 })),
    prefix: t.String({ default: 'bull', minLength: 1 }),
    concurrency: t.Number({ default: 5, minimum: 1 }),
    process: t.Boolean({ default: true }),
  }),
  env: { REDIS_URL: t.Optional(t.String({ minLength: 1 })) },
  setup: ({ provide, options, env, logger, app }) => {
    const url = options.url ?? env.REDIS_URL
    if (!url) {
      throw new Error(
        'bullmq(): no connection string. Pass bullmq({ url }) or set the REDIS_URL environment variable.',
      )
    }
    // BullMQ's workers block on Redis, so commands must wait instead of failing after a few retries
    const connection = new IORedis(url, { maxRetriesPerRequest: null, lazyConnect: true })
    connection.on('error', (error) => logger.error('bullmq redis error', { err: error }))
    const state: Booted = { connection, queues: new Map(), workers: [] }
    booted.set(app, state)

    const queueFor = (job: string): BullQueue => {
      if (job.includes(':')) {
        throw new Error(`bullmq: the job name '${job}' contains ':', which BullMQ does not allow.`)
      }
      let queue = state.queues.get(job)
      if (!queue) {
        queue = new BullQueue(job, { connection, prefix: options.prefix })
        queue.on('error', (error) => logger.error('bullmq queue error', { err: error }))
        state.queues.set(job, queue)
      }
      return queue
    }

    const backoffOf = (retry: JobRetry | undefined) =>
      retry
        ? {
            attempts: retry.attempts,
            backoff: { type: retry.backoff, delay: retry.delay * 1000 },
          }
        : {}

    provide(Queue, {
      async add(job, payload, { at, key, delay, retry } = {}) {
        const wait = at ? Math.max(0, at.getTime() - Date.now()) : delay ? delay * 1000 : 0
        await queueFor(job).add(job, { payload } satisfies Stored, {
          ...backoffOf(retry),
          ...(wait > 0 && { delay: wait }),
          ...(key !== undefined && { jobId: idOf(key) }),
          // finished jobs are not kept, so a key can be used again; failures are kept for a look
          removeOnComplete: true,
          removeOnFail: { count: 1000 },
        })
      },
      async process(job, handler) {
        queueFor(job) // so `cancel` can find the jobs of every name this process works on
        // an app that only adds jobs starts no worker; another app runs them
        if (!options.process) return
        const worker = new Worker<Stored>(
          job,
          async (item) => {
            // attemptsMade counts the tries that failed before this one
            await handler(item.data?.payload, { attempt: item.attemptsMade + 1 })
          },
          { connection, prefix: options.prefix, concurrency: options.concurrency },
        )
        worker.on('error', (error) => logger.error('bullmq worker error', { err: error }))
        // A job whose worker died while running it more than once (BullMQ's stall limit) is failed
        // by the next worker without running it, whatever tries are left. Hand that to the
        // framework so the job's onFailure still runs (ADR-142).
        worker.on('failed', (item, error) => {
          if (!item?.deferredFailure) return
          Promise.resolve(
            handler(item.data?.payload, { attempt: item.attemptsMade, gaveUp: error }),
          ).catch((e) => logger.error('bullmq onFailure failed', { err: e }))
        })
        state.workers.push(worker)
        await worker.waitUntilReady()
      },
      async schedule(job, cron, { timezone } = {}) {
        await queueFor(job).upsertJobScheduler(
          `cron:${job}`,
          { pattern: cron, ...(timezone && { tz: timezone }) },
          { name: job, data: { payload: undefined } satisfies Stored },
        )
      },
      // read by /metrics on every scrape (ADR-132): one round trip to Redis per job name
      async depth(job) {
        const counts = await queueFor(job).getJobCounts(
          'wait',
          'prioritized',
          'delayed',
          'active',
          'failed',
        )
        return {
          waiting: (counts.wait ?? 0) + (counts.prioritized ?? 0),
          delayed: counts.delayed ?? 0,
          active: counts.active ?? 0,
          failed: counts.failed ?? 0,
        }
      },
      async cancel(key) {
        // every instance defines the same jobs, so the queues this process knows are all of them
        for (const queue of state.queues.values()) {
          const found = await queue.getJob(idOf(key))
          if (!found) continue
          const status = await found.getState()
          // a job that is running cannot be removed (the contract says it is not stopped)
          if (status !== 'active') await found.remove().catch(() => {})
        }
      },
    })
  },
  onStart: async ({ app }) => {
    await booted.get(app)?.connection.connect()
  },
  health: async ({ app }) => {
    const answer = await booted.get(app)?.connection.ping()
    return answer === 'PONG'
  },
  onStop: async ({ app }) => {
    const state = booted.get(app)
    if (!state) return
    await Promise.all(state.workers.map((w) => w.close()))
    await Promise.all([...state.queues.values()].map((q) => q.close()))
    state.connection.disconnect()
  },
})
