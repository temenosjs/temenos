import { PgBoss } from 'pg-boss'
import { definePlugin, type JobRetry, Queue, t } from 'temenos'

/** Options of `pgBoss()`. */
export interface PgBossOptions {
  /** The database connection string. It can be the app's own database: pg-boss keeps its tables in its own schema. */
  url: string
  /** The schema pg-boss creates and owns. Default `'pgboss'`. */
  schema?: string
  /** How often an idle worker looks for jobs, in seconds. Default 2. */
  pollSeconds?: number
  /** Most connections pg-boss may open. Default 4. */
  max?: number
}

/** The pg-boss instance of each app. */
const booted = new WeakMap<object, PgBoss>()

/** Jobs are stored as `{ payload }` so a payload may be any JSON value, not only an object. */
interface Stored {
  payload: unknown
}

const sendOptions = (retry: JobRetry | undefined) =>
  retry
    ? {
        retryLimit: retry.attempts - 1,
        retryDelay: retry.delay,
        retryBackoff: retry.backoff === 'exponential',
      }
    : {}

/**
 * Runs `job()`s on a Postgres-backed queue: durable, retried, and shared by every instance of the
 * app, with no Redis. Add it before the modules that define jobs.
 *
 * pg-boss opens its own small connection pool and creates its tables in its own schema on start.
 * `queue.add()` is not part of your own database transaction (see `queue`).
 *
 * @example
 * // src/app.ts
 * import { pgBoss } from '@temenosjs/pg-boss'
 *
 * export const app = createApp().use(pgBoss({ url: env.DATABASE_URL })).use(loanModule)
 */
export const pgBoss = definePlugin({
  name: 'pg-boss',
  temenos: '^1',
  provides: Queue,
  options: t.Object({
    url: t.String({ minLength: 1 }),
    schema: t.String({ default: 'pgboss' }),
    max: t.Number({ default: 4, minimum: 1 }),
    pollSeconds: t.Number({ default: 2, minimum: 0.5 }),
  }),
  setup: ({ provide, options, logger, app }) => {
    const boss = new PgBoss({
      connectionString: options.url,
      schema: options.schema,
      max: options.max,
    })
    boss.on('error', (error) => logger.error('pg-boss error', { err: error }))
    booted.set(app, boss)
    // queues are created on first use, once per name per process
    const known = new Map<string, Promise<void>>()
    const ensure = (name: string, retry?: JobRetry) => {
      let ready = known.get(name)
      if (!ready) {
        ready = boss.createQueue(name, sendOptions(retry))
        known.set(name, ready)
        ready.catch(() => known.delete(name))
      }
      return ready
    }
    provide(Queue, {
      async add(job, payload, { at, key, delay, retry } = {}) {
        await ensure(job, retry)
        await boss.send(job, { payload } satisfies Stored, {
          ...sendOptions(retry),
          ...(at ? { startAfter: at } : delay ? { startAfter: delay } : {}),
          ...(key === undefined ? {} : { singletonKey: key }),
        })
      },
      async process(job, handler, { retry } = {}) {
        await ensure(job, retry)
        await boss.work<Stored>(
          job,
          { pollingIntervalSeconds: options.pollSeconds },
          async (jobs) => {
            // retryCount goes up each time a job is claimed again, so it names the try (0 = first)
            for (const item of jobs) {
              await handler(item.data?.payload, { attempt: item.retryCount + 1 })
            }
          },
        )
      },
      async schedule(job, cron, { timezone } = {}) {
        await ensure(job)
        await boss.schedule(job, cron, null, timezone ? { tz: timezone } : {})
      },
      // read by /metrics on every scrape (ADR-132); pg-boss keeps these counts on its queue row and
      // refreshes them on each monitor pass, so they trail the table by up to that interval
      async depth(job) {
        const queue = await boss.getQueue(job)
        if (!queue) return { waiting: 0 }
        return {
          waiting: queue.readyCount,
          delayed: queue.deferredCount,
          active: queue.activeCount,
          failed: queue.failedCount,
        }
      },
      async cancel(key) {
        // jobs of every queue this process knows (every instance defines the same jobs)
        for (const name of known.keys()) {
          const found = await boss.findJobs(name, { key, queued: true })
          if (found.length > 0)
            await boss.cancel(
              name,
              found.map((j) => j.id),
            )
        }
      },
    })
  },
  onStart: async ({ app }) => {
    await booted.get(app)?.start()
  },
  health: async ({ app }) => {
    await booted.get(app)?.getDb().executeSql('select 1')
  },
  onStop: async ({ app }) => {
    await booted.get(app)?.stop({ graceful: true, timeout: 25_000 })
  },
})
