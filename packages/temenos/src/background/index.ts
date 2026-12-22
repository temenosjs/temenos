import { getAppConfig } from '../app/config'
import { TemenosConfigError } from '../errors/config-error'
import { brokerOf, definitionOfTopic } from '../events/broker'
import { storeOf } from '../events/engine'
import { flaggedNames, messageFlagged } from '../events/secure'
import { type CronRun, cronsOf, nextRunOf, runCronNow } from '../jobs/cron'
import { type JobEntry, jobsOf, memoryInspector, readJobTenant } from '../jobs/engine'
import { DEPTH_TIMEOUT_MS, memoryDepth } from '../jobs/metrics'
import { loggerSettingsOf } from '../logger/logger'
import { redact, scrubSecrets } from '../logger/redact'
import { MAIL_JOB } from '../mail'
import { SEND_JOB as NOTIFY_JOB } from '../notifications/notify'
import {
  type DeadLetter,
  type JobCounts,
  type JobDepth,
  type JobInspector,
  type JobState,
  Mail,
  type OutboxDeadLetter,
  Queue,
  Sms,
  type StoredJob,
} from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, withinTime } from '../plugins/registry'
import { SMS_JOB } from '../sms'

/** One kind of background work of the app: a `job()`, a `cron()`, or queued mail and SMS. */
export interface BackgroundJobSummary {
  /** The job's name. */
  readonly name: string
  /** Set for a `cron()`. */
  readonly cron?: {
    readonly expression: string
    /** The time zone the expression is read in; missing means UTC. */
    readonly timezone?: string
    /** The next occurrence, or `null` when there is none. */
    readonly next: Date | null
    /**
     * Its latest run that ended. `null`: none is known. With a queue it is the latest one the queue
     * still keeps; without one, the latest on this instance.
     */
    readonly lastRun: CronRun | null
  }
  /** Counts, or `undefined` when the queue does not tell them (or did not answer in time). */
  readonly depth?: JobDepth
  /** Whether its jobs can be listed, retried and removed (`false` for SQS and RabbitMQ). */
  readonly inspectable: boolean
}

/** One job, ready for a person to read: sensitive fields of the payload are `[REDACTED]`. */
export interface BackgroundJob extends Omit<StoredJob, 'payload'> {
  /**
   * The payload, redacted like a log line: names such as `password` and `token`, the names in
   * `createApp({ logger: { redact } })`, and fields marked `pii` or `secret`. The body of queued
   * mail and the variables of queued SMS are left out.
   */
  readonly payload: unknown
  /** The tenant it was added in, or `null`. */
  readonly tenantId: string | null
}

/** Which jobs `background.list` answers. */
export interface BackgroundList {
  /** Only jobs of this name. Default: every job of the app. */
  job?: string
  /** The state they are in. */
  state: JobState
  /** At most this many, 1 to 200. Default 50. */
  limit?: number
  /** Skip this many first, up to 10,000. Default 0. */
  offset?: number
}

/** A message this service gave up on, from the broker's dead-letter queue or the outbox. */
export interface FailedMessage {
  /** Names it in `retryMessage` and `discardMessage`, together with `source`. */
  readonly id: string
  /**
   * `'broker'`: a message from another service (or this one) that this service's listener kept
   * failing on. `'outbox'`: an event of this app one of its own listeners kept failing on.
   */
  readonly source: 'broker' | 'outbox'
  /** The event's name; from a broker, its topic. */
  readonly name: string
  readonly attempts: number
  /** What the listener threw last. */
  readonly error: string
  readonly failedAt: Date
  /** The event data, redacted as `BackgroundJob.payload`. */
  readonly payload: unknown
  readonly requestId: string | null
  /** The user whose work sent it. */
  readonly userId: string | null
}

const HIDDEN = '[HIDDEN]'
const MAX_OFFSET = 10_000

function registryFor(what: string): Registry {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `background.${what} was called outside a request or job run of an app. Call it from a route handler, or inside runWithContext(app, fn).`,
    )
  }
  return registry
}

/** What a person may see of stored data: the log's own rules, and names flagged in any event. */
function shown(registry: Registry, value: unknown, flagged: ReadonlySet<string>): unknown {
  const settings = loggerSettingsOf(registry.app)
  const keys = new Set([...(settings?.flaggedKeys() ?? []), ...messageFlagged, ...flagged])
  return redact(value, { keys, paths: settings?.redact ?? [] })
}

/** What a message says, by the channel it goes out on. */
const CONTENT: Record<string, readonly string[]> = {
  email: ['html', 'text'],
  sms: ['variables'],
  push: ['body', 'data'],
}

/** Queued messages carry reset links and one-time codes: their content is never shown. */
function withoutContent(job: string, payload: unknown): unknown {
  const channel =
    job === MAIL_JOB
      ? 'email'
      : job === SMS_JOB
        ? 'sms'
        : job === NOTIFY_JOB
          ? (payload as { channel?: string } | null)?.channel
          : undefined
  const fields = channel === undefined ? undefined : CONTENT[channel]
  const message = (payload as { message?: unknown } | null)?.message
  if (!fields || typeof message !== 'object' || message === null) return payload
  const copy: Record<string, unknown> = { ...message }
  for (const field of fields) if (copy[field] !== undefined) copy[field] = HIDDEN
  return { ...(payload as object), message: copy }
}

/** The app's jobs by name: `job()`s, `cron()`s, and the mail and SMS queues when they can be used. */
function namesOf(registry: Registry): Map<string, JobEntry | undefined> {
  const names = new Map<string, JobEntry | undefined>()
  for (const [name, entry] of jobsOf(registry).jobs) names.set(name, entry)
  for (const [name, entry] of cronsOf(registry).crons) names.set(name, entry.job)
  // registered with the first mail.queue(): before that, this instance may still find some waiting
  if (getProvider(registry, Mail) && !names.has(MAIL_JOB)) names.set(MAIL_JOB, undefined)
  if (getProvider(registry, Sms) && !names.has(SMS_JOB)) names.set(SMS_JOB, undefined)
  return names
}

function inspectorOf(registry: Registry): JobInspector | undefined {
  const provider = getProvider(registry, Queue)
  return provider ? provider.inspect : memoryInspector(registry)
}

/** The inspector, or the reason there is none. */
function needInspector(registry: Registry, what: string): JobInspector {
  const inspector = inspectorOf(registry)
  if (inspector) return inspector
  throw new TemenosConfigError(
    `background.${what}: the installed queue cannot list, retry or remove single jobs (SQS and RabbitMQ cannot). Use its own console, or @temenosjs/pg-boss or @temenosjs/bullmq.`,
  )
}

function toBackgroundJob(
  registry: Registry,
  stored: StoredJob,
  entry: JobEntry | undefined,
): BackgroundJob {
  const { payload, tenantId } = readJobTenant(stored.payload)
  const max = stored.maxAttempts ?? entry?.retry.attempts
  return {
    ...stored,
    payload: shown(registry, withoutContent(stored.job, payload), new Set()),
    tenantId,
    // a job run again by hand may go past its first limit
    ...(max !== undefined && { maxAttempts: Math.max(max, stored.attempts) }),
    ...(stored.error !== undefined && { error: scrubSecrets(stored.error) }),
  }
}

const STAMP: Record<JobState, (job: StoredJob) => number> = {
  waiting: (job) => job.createdAt.getTime(),
  delayed: (job) => job.runAt?.getTime() ?? 0,
  active: (job) => job.startedAt?.getTime() ?? 0,
  failed: (job) => -(job.finishedAt?.getTime() ?? 0),
  done: (job) => -(job.finishedAt?.getTime() ?? 0),
}

const whole = (value: number | undefined, fallback: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.trunc(Number.isFinite(value) ? (value as number) : fallback)))

/** The width of one point of `background.history`: whole in almost every time zone. */
const HISTORY_MINUTES = 30

/** The latest run a queue still keeps of a cron. */
async function lastQueueRun(inspector: JobInspector, job: string): Promise<CronRun | null> {
  const [done, failed] = await Promise.all(
    (['done', 'failed'] as const).map((state) => inspector.list({ job, state, limit: 1 })),
  )
  const latest = [...(done ?? []), ...(failed ?? [])].sort(
    (a, b) => STAMP.done(a) - STAMP.done(b),
  )[0]
  if (!latest?.finishedAt) return null
  return {
    at: latest.finishedAt,
    outcome: latest.state === 'failed' ? 'failed' : 'ok',
    ...(latest.error !== undefined && { error: scrubSecrets(latest.error) }),
  }
}

const letterKeys = (registry: Registry, letter: DeadLetter) =>
  flaggedNames(definitionOfTopic(registry, letter.message.topic)?.schema)

const fromBroker = (registry: Registry, letter: DeadLetter): FailedMessage => ({
  id: letter.id,
  source: 'broker',
  name: letter.message.topic,
  attempts: letter.attempts,
  error: scrubSecrets(letter.reason),
  failedAt: new Date(letter.failedAt),
  payload: shown(registry, letter.message.payload, letterKeys(registry, letter)),
  requestId: letter.message.requestId,
  userId: letter.message.actor,
})

const fromOutbox = (registry: Registry, letter: OutboxDeadLetter): FailedMessage => ({
  id: letter.id,
  source: 'outbox',
  name: letter.name,
  attempts: letter.attempts,
  error: scrubSecrets(letter.error),
  failedAt: letter.failedAt,
  payload: shown(registry, letter.payload, new Set()),
  requestId: letter.requestId,
  userId: letter.userId,
})

/** This service's own dead letters: the broker holds every service's, and those are theirs. */
function deadLettersOf(registry: Registry) {
  const broker = brokerOf(registry)
  const group = getAppConfig(registry.app).service.name
  return broker && group ? { letters: broker.deadLetters, group } : undefined
}

/**
 * Reads and changes the app's background work: jobs, crons and messages that failed for good. It is
 * what `@temenosjs/jobs-dashboard` is built on; use it for an admin page of your own.
 *
 * It covers **every tenant and user** and checks nothing: call it only from routes your own
 * operators can reach (`{ role: 'admin' }`). Each change writes a log line with who made it.
 *
 * @example
 * import { background, routes } from 'temenos'
 *
 * export const opsRoutes = routes('/ops')
 *   .get('/failed-jobs', () => background.list({ state: 'failed' }), { role: 'admin' })
 *   .post('/failed-jobs/:job/:id/retry', async ({ params }) => ({
 *     retried: await background.retry(params.job, params.id),
 *   }), { role: 'admin' })
 */
export const background = {
  /** Every kind of background work of the app with its counts, by name. */
  async jobs(): Promise<BackgroundJobSummary[]> {
    const registry = registryFor('jobs()')
    const provider = getProvider(registry, Queue)
    const inspector = inspectorOf(registry)
    const crons = cronsOf(registry).crons
    // a queue that hangs leaves its figures out instead of holding the page
    const read = async <T>(name: string, get: () => Promise<T> | undefined) => {
      try {
        return await withinTime(
          Promise.resolve().then(get),
          DEPTH_TIMEOUT_MS,
          `the figures of the '${name}' queue`,
        )
      } catch (error) {
        registry.logger.warn('could not read a queue', { job: name, err: error })
        return undefined
      }
    }
    return Promise.all(
      [...namesOf(registry).keys()].sort().map(async (name): Promise<BackgroundJobSummary> => {
        const cron = crons.get(name)
        const queued = provider ? provider.schedule !== undefined : false
        const [depth, lastRun] = await Promise.all([
          read(name, () =>
            provider
              ? (inspector?.depth?.(name) ?? provider.depth?.(name))
              : Promise.resolve(memoryDepth(registry, name)),
          ),
          !cron
            ? undefined
            : queued
              ? inspector && read(name, () => lastQueueRun(inspector, name))
              : cron.lastRun,
        ])
        return {
          name,
          ...(cron && {
            cron: {
              expression: cron.expression,
              ...(cron.timezone && { timezone: cron.timezone }),
              next: nextRunOf(cron),
              lastRun: lastRun
                ? {
                    ...lastRun,
                    ...(lastRun.error !== undefined && { error: scrubSecrets(lastRun.error) }),
                  }
                : null,
            },
          }),
          ...(depth && { depth }),
          inspectable: inspector !== undefined,
        }
      }),
    )
  },

  /**
   * Jobs in one state: `failed` and `done` with the latest first, `delayed` with the first due
   * first, the others with the oldest first. Empty for a queue that cannot list its jobs, and
   * `done` only holds what the queue keeps (BullMQ keeps finished runs of crons only).
   */
  async list(options: BackgroundList): Promise<BackgroundJob[]> {
    const registry = registryFor('list()')
    const inspector = inspectorOf(registry)
    if (!inspector) return []
    const known = namesOf(registry)
    const names = options.job === undefined ? [...known.keys()] : [options.job]
    const limit = whole(options.limit, 50, 1, 200)
    const offset = whole(options.offset, 0, 0, MAX_OFFSET)
    const { state } = options
    const only = names.length === 1
    // each job name is a queue of its own: read enough of each to cut the page out of all of them
    const found = await Promise.all(
      names
        .filter((job) => known.has(job))
        .map((job) =>
          inspector.list(
            only ? { job, state, limit, offset } : { job, state, limit: offset + limit },
          ),
        ),
    )
    return found
      .flat()
      .sort((a, b) => STAMP[state](a) - STAMP[state](b))
      .slice(only ? 0 : offset, only ? limit : offset + limit)
      .map((job) => toBackgroundJob(registry, job, known.get(job.job)))
  },

  /**
   * How many jobs and cron runs finished and failed for good per half hour, oldest first, up to the
   * half hour that runs now: of one `job`, or of all together. It goes back `hours` (1 to 24,
   * default 24). `null` when the queue does not know (SQS, RabbitMQ).
   *
   * Postgres counts the jobs it still has, so one that was deleted, or run again, moves or is gone.
   * Redis counts from the first run with a `@temenosjs/bullmq` that keeps history; memory counts
   * for this instance since it started.
   */
  async history(options: { job?: string; hours?: number } = {}): Promise<JobCounts[] | null> {
    const registry = registryFor('history()')
    const inspector = inspectorOf(registry)
    if (!inspector?.history) return null
    const known = [...namesOf(registry).keys()]
    const names = options.job === undefined ? known : known.filter((name) => name === options.job)
    const step = HISTORY_MINUTES * 60_000
    const count = whole(options.hours, 24, 1, 24) * (60 / HISTORY_MINUTES)
    const start = (Math.floor(Date.now() / step) - count + 1) * step
    const points = Array.from({ length: count }, (_, i) => ({
      at: new Date(start + i * step),
      done: 0,
      failed: 0,
    }))
    const found = await Promise.all(
      names.map((name) =>
        withinTime(
          Promise.resolve(
            inspector.history?.(name, { since: new Date(start), minutes: HISTORY_MINUTES }),
          ),
          DEPTH_TIMEOUT_MS,
          `the history of the '${name}' queue`,
        ),
      ),
    )
    for (const counts of found.flat()) {
      const point = counts && points[Math.floor((counts.at.getTime() - start) / step)]
      if (!point) continue
      point.done += counts.done
      point.failed += counts.failed
    }
    return points
  },

  /** One job, or `null` when the queue no longer has it. */
  async get(job: string, id: string): Promise<BackgroundJob | null> {
    const registry = registryFor('get()')
    const known = namesOf(registry)
    const found = known.has(job) ? await inspectorOf(registry)?.get(job, id) : undefined
    return found ? toBackgroundJob(registry, found, known.get(job)) : null
  },

  /**
   * Runs a failed job again, or a delayed one (a retry included) now. Resolves `false` when it is
   * gone or in another state. Throws when the queue cannot do it (SQS, RabbitMQ).
   */
  async retry(job: string, id: string): Promise<boolean> {
    const registry = registryFor('retry()')
    const inspector = needInspector(registry, 'retry()')
    const done = namesOf(registry).has(job) && (await inspector.retry(job, id))
    if (done) registry.logger.info('job run again by hand', { job, jobId: id })
    return done
  },

  /**
   * Cancels a job that waits, or throws away one that failed. Resolves `false` when it is gone,
   * finished or running (a running job is never stopped), or is a cron's next run held by its
   * schedule. Throws when the queue cannot do it (SQS, RabbitMQ).
   */
  async remove(job: string, id: string): Promise<boolean> {
    const registry = registryFor('remove()')
    const inspector = needInspector(registry, 'remove()')
    const done = namesOf(registry).has(job) && (await inspector.remove(job, id))
    if (done) registry.logger.info('job removed by hand', { job, jobId: id })
    return done
  },

  /** Runs a cron once now, on top of its schedule. Resolves `false` when no cron has this name. */
  async runCron(name: string): Promise<boolean> {
    const registry = registryFor('runCron()')
    const entry = cronsOf(registry).crons.get(name)
    if (!entry) return false
    await runCronNow(registry, entry)
    registry.logger.info('cron run by hand', { cron: name })
    return true
  },

  /**
   * Messages this service gave up on, the latest first: events of its outbox whose listener failed
   * 8 times, and messages from the broker that failed 5 times (what `tmn dlq` shows). At most
   * `limit` of them (1 to 200, default 50); `total` counts them all.
   */
  async messages(
    options: { limit?: number } = {},
  ): Promise<{ messages: FailedMessage[]; total: number }> {
    const registry = registryFor('messages()')
    const limit = whole(options.limit, 50, 1, 200)
    const outbox = storeOf(registry)?.deadLetters
    const dead = deadLettersOf(registry)
    const [events, eventCount, letters, letterCount] = await Promise.all([
      outbox?.list({ limit }) ?? [],
      outbox?.count() ?? 0,
      dead?.letters.list({ group: dead.group, limit }) ?? [],
      dead?.letters.count({ group: dead.group }) ?? 0,
    ])
    return {
      messages: [
        ...events.map((letter) => fromOutbox(registry, letter)),
        ...letters.map((letter) => fromBroker(registry, letter)),
      ]
        .sort((a, b) => b.failedAt.getTime() - a.failedAt.getTime())
        .slice(0, limit),
      total: eventCount + letterCount,
    }
  },

  /**
   * Delivers a failed message again, to the listeners that did not handle it, with all its tries.
   * Resolves `false` when it is gone.
   */
  retryMessage: (message: Pick<FailedMessage, 'source' | 'id'>) => settle('retry', message),

  /** Deletes a failed message for good. Resolves `false` when it is gone. */
  discardMessage: (message: Pick<FailedMessage, 'source' | 'id'>) => settle('discard', message),
}

async function settle(
  action: 'retry' | 'discard',
  { source, id }: Pick<FailedMessage, 'source' | 'id'>,
): Promise<boolean> {
  const registry = registryFor(`${action}Message()`)
  let done = false
  if (source === 'outbox') done = (await storeOf(registry)?.deadLetters?.[action](id)) ?? false
  else {
    const dead = deadLettersOf(registry)
    // the broker answers for every service: only one of this service's own may be touched
    const own = await dead?.letters.list({ group: dead.group, limit: MAX_OFFSET })
    if (dead && own?.some((letter) => letter.id === id)) done = await dead.letters[action](id)
  }
  if (done)
    registry.logger.info(
      action === 'retry' ? 'failed message sent again by hand' : 'failed message deleted by hand',
      { source, messageId: id },
    )
  return done
}
