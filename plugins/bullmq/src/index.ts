import { type Job as BullJob, Queue as BullQueue, Worker } from 'bullmq'
import IORedis from 'ioredis'
import { definePlugin, type JobRetry, type JobState, Queue, type StoredJob, t } from 'temenos'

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
  /**
   * How long `queue.add` (and `cancel`, `schedule` and the queue's figures on `/metrics`) may wait
   * for Redis before it fails, in milliseconds. A job refused this way is not sent later. Inside
   * `transaction()` with an outbox table the job is kept and added once Redis is back. Default 2000.
   */
  timeout?: number
}

interface Booted {
  /** Adds and reads jobs. Fails instead of waiting for a Redis that is away (ADR-155). */
  producer: IORedis
  /** What the workers block on. Waits for Redis for as long as it takes. */
  connection: IORedis
  queues: Map<string, BullQueue>
  workers: Worker[]
}

/** The BullMQ state of each app. */
const booted = new WeakMap<object, Booted>()

/** How ioredis's error starts when a command was refused before it was written. */
const NOT_SENT = "Stream isn't writeable"

/** Jobs are stored as `{ payload }` so a payload may be any JSON value, not only an object. */
interface Stored {
  payload: unknown
}

/**
 * A BullMQ job id from a job's `key`. Ids may not be integers or contain `:`, so every id gets a
 * `k-` prefix and a colon is written as `%3A`.
 */
const idOf = (key: string) => `k-${key.replaceAll('%', '%25').replaceAll(':', '%3A')}`

/** The `key` a job was added with, from the id `idOf` made of it. */
const keyOf = (id: string | undefined) =>
  id?.startsWith('k-') ? id.slice(2).replaceAll('%3A', ':').replaceAll('%25', '%') : undefined

/** What BullMQ calls each state (Temenos JS never sets a priority, so `prioritized` stays empty). */
const STATES = {
  waiting: 'waiting',
  delayed: 'delayed',
  active: 'active',
  failed: 'failed',
  done: 'completed',
} as const satisfies Record<JobState, string>
const stateOf = (name: string): JobState | undefined =>
  (Object.keys(STATES) as JobState[]).find((state) => STATES[state] === name)

/** A BullMQ job as the framework reads it (`QueueProvider.inspect`). */
function toStored(item: BullJob<Stored>, state: JobState): StoredJob {
  const key = keyOf(item.id)
  const last = state === 'active' ? item.attemptsMade + 1 : item.attemptsMade
  return {
    id: String(item.id),
    job: item.name,
    state,
    payload: item.data?.payload,
    attempts: last,
    maxAttempts: item.opts.attempts ?? 1,
    ...(key !== undefined && { key }),
    createdAt: new Date(item.timestamp),
    ...(state === 'delayed' && {
      runAt: new Date((item.processedOn ?? item.timestamp) + item.delay),
    }),
    ...(item.processedOn !== undefined && { startedAt: new Date(item.processedOn) }),
    ...(item.finishedOn !== undefined && { finishedAt: new Date(item.finishedOn) }),
    ...(item.failedReason && { error: item.failedReason }),
  }
}

/** Finished runs of a cron kept in Redis, so the last ones can be looked at. */
const KEEP_CRON_RUNS = 20
/** Minutes of finished and failed counts kept in Redis per job name: a day. */
const KEEP_MINUTES = 24 * 60

/**
 * Runs `job()`s on a Redis-backed queue (BullMQ): durable, retried, delayed, and shared by every
 * instance of the app. Add it before the modules that define jobs.
 *
 * BullMQ opens its own Redis connections (it needs blocking ones), so it does not share the
 * `redis()` cache plugin's. While Redis is away `queue.add` fails after `timeout` (2 seconds)
 * instead of holding the request; the workers wait and carry on when it is back. With `process: false` the app adds jobs and runs none of them, so a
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
    timeout: t.Number({ default: 2000, minimum: 10 }),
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
    // Jobs are added on a connection of their own, which fails instead of queueing commands: a
    // request must not hang while Redis is away, and a command kept for later would add the job a
    // second time, after the caller (or the outbox) tried again (ADR-155).
    const producer = new IORedis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: options.timeout,
      // a connection that stopped answering is dropped and made again
      socketTimeout: options.timeout,
    })
    producer.on('error', () => {}) // reported by the queues that use it, below
    const state: Booted = { producer, connection, queues: new Map(), workers: [] }
    booted.set(app, state)

    /** Resolves when the connection is up; rejects when it is not by `deadline`. */
    const online = async (deadline: number) => {
      if (producer.status === 'ready') return
      if (producer.status === 'wait') producer.connect().catch(() => {})
      await new Promise<void>((resolve, reject) => {
        const onReady = () => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(
          () => {
            producer.off('ready', onReady)
            reject(new Error(`bullmq: Redis is not reachable (waited ${options.timeout} ms)`))
          },
          Math.max(0, deadline - Date.now()),
        )
        producer.once('ready', onReady)
      })
    }

    /**
     * Runs `work` once Redis can take a command, waiting out a short outage up to `timeout`. A lost
     * connection reads as `ready` for a moment longer; ioredis then refuses the command without
     * sending it, so waiting again is safe. A command that was sent is never repeated here: Redis
     * may have run it.
     */
    const whenOnline = async <T>(work: () => Promise<T>): Promise<T> => {
      const deadline = Date.now() + options.timeout
      for (;;) {
        await online(deadline)
        try {
          return await work()
        } catch (error) {
          const unsent = error instanceof Error && error.message.startsWith(NOT_SENT)
          if (!unsent || Date.now() >= deadline) throw error
          await Bun.sleep(10)
        }
      }
    }

    const queueFor = (job: string): BullQueue => {
      if (job.includes(':')) {
        throw new Error(`bullmq: the job name '${job}' contains ':', which BullMQ does not allow.`)
      }
      let queue = state.queues.get(job)
      if (!queue) {
        queue = new BullQueue(job, { connection: producer, prefix: options.prefix })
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

    /** How each job is retried, for the runs its cron schedule adds. */
    const retries = new Map<string, JobRetry>()
    const crons = new Set<string>()

    provide(Queue, {
      async add(job, payload, { at, key, delay, retry } = {}) {
        const queue = queueFor(job)
        const wait = at ? Math.max(0, at.getTime() - Date.now()) : delay ? delay * 1000 : 0
        await whenOnline(() =>
          queue.add(job, { payload } satisfies Stored, {
            ...backoffOf(retry),
            ...(wait > 0 && { delay: wait }),
            ...(key !== undefined && { jobId: idOf(key) }),
            // finished jobs are not kept, so a key can be used again; failures are kept for a look,
            // and so is a cron run by hand, like those of its schedule
            removeOnComplete: crons.has(job) ? { count: KEEP_CRON_RUNS } : true,
            removeOnFail: { count: 1000 },
          }),
        )
      },
      async process(job, handler, { retry } = {}) {
        if (retry) retries.set(job, retry)
        queueFor(job) // so `cancel` can find the jobs of every name this process works on
        // an app that only adds jobs starts no worker; another app runs them
        if (!options.process) return
        const worker = new Worker<Stored>(
          job,
          async (item) => {
            // attemptsMade counts the tries that failed before this one
            await handler(item.data?.payload, { attempt: item.attemptsMade + 1 })
          },
          {
            connection,
            prefix: options.prefix,
            concurrency: options.concurrency,
            // two small counters a minute in Redis: what `history` reads
            metrics: { maxDataPoints: KEEP_MINUTES },
          },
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
        const queue = queueFor(job)
        crons.add(job)
        await whenOnline(() =>
          queue.upsertJobScheduler(
            `cron:${job}`,
            { pattern: cron, ...(timezone && { tz: timezone }) },
            {
              name: job,
              data: { payload: undefined } satisfies Stored,
              // retried like any job; without a limit BullMQ keeps every finished run for good
              opts: {
                ...backoffOf(retries.get(job)),
                removeOnComplete: { count: KEEP_CRON_RUNS },
                removeOnFail: { count: 1000 },
              },
            },
          ),
        )
      },
      // read by /metrics on every scrape (ADR-132): one round trip to Redis per job name
      async depth(job) {
        const queue = queueFor(job)
        const counts = await whenOnline(() =>
          queue.getJobCounts('wait', 'prioritized', 'delayed', 'active', 'failed'),
        )
        return {
          waiting: (counts.wait ?? 0) + (counts.prioritized ?? 0),
          delayed: counts.delayed ?? 0,
          active: counts.active ?? 0,
          failed: counts.failed ?? 0,
        }
      },
      inspect: {
        async list({ job, state, limit, offset = 0 }) {
          const queue = queueFor(job)
          const newestFirst = state === 'failed' || state === 'done'
          const found = await whenOnline(() =>
            queue.getJobs([STATES[state]], offset, offset + limit - 1, !newestFirst),
          )
          // a job that went away between the two reads comes back empty
          return found.filter(Boolean).map((item) => toStored(item as BullJob<Stored>, state))
        },
        async get(job, id) {
          const queue = queueFor(job)
          const item = await whenOnline(() => queue.getJob(id))
          const state = item && stateOf(await item.getState())
          return item && state ? toStored(item as BullJob<Stored>, state) : undefined
        },
        async history(job, { since, minutes }) {
          const queue = queueFor(job)
          const read = async (type: 'completed' | 'failed') => {
            const { meta, data } = await whenOnline(() => queue.getMetrics(type))
            // BullMQ closes a minute when the next job ends: `prevTS` is in the minute still open,
            // whose jobs are `count - prevCount`, and `data` has the minutes before it, latest first
            const open = Math.floor(meta.prevTS / 60_000)
            return [meta.count - meta.prevCount, ...data].map((ended, i) => ({
              at: new Date(Math.floor((open - i) / minutes) * minutes * 60_000),
              ended,
            }))
          }
          const [done, failed] = await Promise.all([read('completed'), read('failed')])
          return [
            ...done.map(({ at, ended }) => ({ at, done: ended, failed: 0 })),
            ...failed.map(({ at, ended }) => ({ at, done: 0, failed: ended })),
          ].filter((counts) => counts.at >= since && counts.done + counts.failed > 0)
        },
        async retry(job, id) {
          const queue = queueFor(job)
          const item = await whenOnline(() => queue.getJob(id))
          const state = await item?.getState()
          try {
            // its tries start again, so it gets every retry it had the first time
            if (state === 'failed') await item?.retry('failed', { resetAttemptsMade: true })
            else if (state === 'delayed') await item?.promote()
            else return false
            return true
          } catch (error) {
            // another click, or the clock, moved it meanwhile
            if ((await item?.getState()) !== state) return false
            throw error
          }
        },
        async remove(job, id) {
          const queue = queueFor(job)
          const item = await whenOnline(() => queue.getJob(id))
          const state = await item?.getState()
          if (!item || (state !== 'waiting' && state !== 'delayed' && state !== 'failed'))
            return false
          // the next run of a cron belongs to its schedule, which BullMQ does not let go of
          if (item.repeatJobKey && state === 'delayed') return false
          try {
            await item.remove()
            return true
          } catch (error) {
            if ((await item.getState()) !== state) return false // a worker took it meanwhile
            throw error
          }
        },
      },
      async cancel(key) {
        // every instance defines the same jobs, so the queues this process knows are all of them
        for (const queue of state.queues.values()) {
          const found = await whenOnline(() => queue.getJob(idOf(key)))
          if (!found) continue
          const status = await found.getState()
          // a job that is running cannot be removed (the contract says it is not stopped)
          if (status !== 'active') await found.remove().catch(() => {})
        }
      },
    })
  },
  onStart: async ({ app }) => {
    const state = booted.get(app)
    await Promise.all([state?.producer.connect(), state?.connection.connect()])
  },
  health: async ({ app }) => {
    const answer = await booted.get(app)?.producer.ping()
    return answer === 'PONG'
  },
  onStop: async ({ app }) => {
    const state = booted.get(app)
    if (!state) return
    await Promise.all(state.workers.map((w) => w.close()))
    await Promise.all([...state.queues.values()].map((q) => q.close()))
    state.producer.disconnect()
    state.connection.disconnect()
  },
})
