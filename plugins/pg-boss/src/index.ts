import { PgBoss } from 'pg-boss'
import { definePlugin, type JobRetry, type JobState, Queue, type StoredJob, t } from 'temenos'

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

/** Each state as pg-boss stores it. `created` and `retry` jobs are due once `start_after` has passed. */
const WHERE: Record<JobState, string> = {
  waiting: `state < 'active' and start_after <= now()`,
  delayed: `state < 'active' and start_after > now()`,
  active: `state = 'active'`,
  failed: `state = 'failed'`,
  done: `state = 'completed'`,
}
const ORDER: Record<JobState, string> = {
  waiting: 'created_on, id',
  delayed: 'start_after, id',
  active: 'started_on, id',
  failed: 'completed_on desc, id',
  done: 'completed_on desc, id',
}
const COLUMNS = `id, name, data, state::text as state, retry_count, retry_limit, singleton_key,
  created_on, start_after, started_on, completed_on, output, start_after > now() as later`

type Row = Record<string, unknown>

/** The message in what pg-boss kept of an error: `{ message }`, or `{ value: { message } }` for its own. */
function errorOf(output: unknown): string | undefined {
  if (typeof output !== 'object' || output === null) return undefined
  const { message, value } = output as { message?: unknown; value?: unknown }
  if (typeof message === 'string') return message
  return typeof value === 'string' ? value : errorOf(value)
}

/** A row of pg-boss's job table as the framework reads it (`QueueProvider.inspect`). */
function toStored(row: Row): StoredJob | undefined {
  const states: Record<string, JobState> = { active: 'active', failed: 'failed', completed: 'done' }
  const stored = String(row.state)
  const queued = stored === 'created' || stored === 'retry'
  const state = queued ? (row.later ? 'delayed' : 'waiting') : states[stored]
  if (!state) return undefined // cancelled: it is out of the queue
  const date = (value: unknown) => new Date(value as string | Date)
  const error = state === 'done' ? undefined : errorOf(row.output)
  return {
    id: String(row.id),
    job: String(row.name),
    state,
    payload: (row.data as Stored | null)?.payload,
    // retry_count goes up when a retry is claimed, so a job that has run once still has 0
    attempts: stored === 'created' ? 0 : Number(row.retry_count) + 1,
    maxAttempts: Number(row.retry_limit) + 1,
    ...(typeof row.singleton_key === 'string' && { key: row.singleton_key }),
    createdAt: date(row.created_on),
    ...(state === 'delayed' && { runAt: date(row.start_after) }),
    ...(row.started_on ? { startedAt: date(row.started_on) } : {}),
    ...(row.completed_on ? { finishedAt: date(row.completed_on) } : {}),
    ...(error !== undefined && { error }),
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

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
    // pg-boss has no call that lists jobs by state, so these read its job table
    const table = `"${options.schema.replaceAll('"', '""')}".job`
    const select = async (sql: string, values: unknown[]): Promise<Row[]> =>
      (await boss.getDb().executeSql(sql, values)).rows as Row[]
    const find = async (job: string, id: string): Promise<StoredJob | undefined> => {
      if (!UUID.test(id)) return undefined
      const [row] = await select(`select ${COLUMNS} from ${table} where name = $1 and id = $2`, [
        job,
        id,
      ])
      return row && toStored(row)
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
      inspect: {
        async list({ job, state, limit, offset = 0 }) {
          const rows = await select(
            `select ${COLUMNS} from ${table} where name = $1 and ${WHERE[state]}
             order by ${ORDER[state]} limit $2 offset $3`,
            [job, limit, offset],
          )
          return rows.map(toStored).filter((found) => found !== undefined)
        },
        get: find,
        // counted now: `depth` reads figures pg-boss refreshes only every so often
        async depth(job) {
          const [row] = await select(
            `select count(*) filter (where ${WHERE.waiting})::int as waiting,
               count(*) filter (where ${WHERE.delayed})::int as delayed,
               count(*) filter (where ${WHERE.active})::int as active,
               count(*) filter (where ${WHERE.failed})::int as failed
             from ${table} where name = $1 and state not in ('completed', 'cancelled')`,
            [job],
          )
          return {
            waiting: Number(row?.waiting ?? 0),
            delayed: Number(row?.delayed ?? 0),
            active: Number(row?.active ?? 0),
            failed: Number(row?.failed ?? 0),
          }
        },
        // read through pg-boss's index on (name, completed_on), so it costs what ended in that time
        async history(job, { since, minutes }) {
          const rows = await select(
            `select floor(extract(epoch from completed_on) / $3)::float8 * $3 as at,
               count(*) filter (where state = 'completed')::int as done,
               count(*) filter (where state = 'failed')::int as failed
             from ${table}
             where name = $1 and completed_on >= $2 and state in ('completed', 'failed')
             group by 1`,
            [job, since, minutes * 60],
          )
          return rows.map((row) => ({
            at: new Date(Number(row.at) * 1000),
            done: Number(row.done),
            failed: Number(row.failed),
          }))
        },
        async retry(job, id) {
          const found = await find(job, id)
          if (found?.state === 'failed') return (await boss.retry(job, id)).affected > 0
          if (found?.state !== 'delayed') return false
          return (await boss.update(job, undefined, { id, startAfter: new Date() })).updated > 0
        },
        async remove(job, id) {
          const found = await find(job, id)
          if (found?.state === 'failed') return (await boss.deleteJob(job, id)).affected > 0
          if (found?.state !== 'waiting' && found?.state !== 'delayed') return false
          return (await boss.cancel(job, id)).affected > 0
        },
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
