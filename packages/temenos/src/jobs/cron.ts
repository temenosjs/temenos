import { Cron } from 'croner'
import { Elysia } from 'elysia'
import { TemenosConfigError } from '../errors/config-error'
import { Database, Queue } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, registryOf } from '../plugins/registry'
import { countEnd, DEFAULT_RETRY, type JobEntry, jobsOf, runJob } from './engine'

/** Cron settings (ADR-048). Tests may change them. */
export const CRON = {
  /**
   * How long an occurrence's lock is kept after the run ends, so an instance whose clock is a few
   * seconds behind finds the lock still taken and skips instead of running the occurrence again.
   * The hold never reaches the next occurrence: for a cron more often than this, it ends
   * `releaseMs` before the next one, so short intervals still run on schedule.
   */
  skewMs: 5_000,
  /** How long before the next occurrence a held lock is let go (at most a quarter of the gap). */
  releaseMs: 250,
  /** The longest a timer waits at once (setTimeout's limit); longer waits are made in steps. */
  maxWaitMs: 2 ** 31 - 1,
}

/** How a cron's latest run went. */
export interface CronRun {
  /** When it ended. */
  readonly at: Date
  readonly outcome: 'ok' | 'failed'
  /** What it threw. */
  readonly error?: string
}

interface CronEntry {
  readonly name: string
  readonly expression: string
  readonly timezone: string | undefined
  readonly job: JobEntry
  boundTo: unknown
  /** The latest run on this instance, for a cron no queue runs. */
  lastRun?: CronRun
}

interface CronsState {
  readonly crons: Map<string, CronEntry>
  readonly timers: Set<ReturnType<typeof setTimeout>>
  readonly inflight: Set<Promise<unknown>>
  stopped: boolean
  warnedNoLock: boolean
}

const states = new WeakMap<Registry, CronsState>()

export function cronsOf(registry: Registry): CronsState {
  let state = states.get(registry)
  if (!state) {
    state = {
      crons: new Map(),
      timers: new Set(),
      inflight: new Set(),
      stopped: false,
      warnedNoLock: false,
    }
    states.set(registry, state)
    const own = state
    // started again after a shutdown: each cron arms its timer (or binds to the queue) anew
    registry.reopen.push(() => {
      own.stopped = false
      for (const entry of own.crons.values()) {
        entry.boundTo = undefined
        entry.job.boundTo = undefined
      }
    })
  }
  return state
}

const track = (state: CronsState, work: Promise<unknown>) => {
  state.inflight.add(work)
  void work.finally(() => state.inflight.delete(work))
}

const parse = (expression: string, timezone: string | undefined) =>
  new Cron(expression, { paused: true, ...(timezone && { timezone }) })

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)))

/**
 * When an occurrence's lock may be let go: `skewMs` after it, or `releaseMs` before the next
 * occurrence if that comes sooner. The lock is keyed on the cron's name, so a run still going at the
 * next occurrence makes it skip; the hold itself never does.
 */
export function holdUntil(at: Date, pattern: Cron): number {
  const start = at.getTime()
  const following = pattern.nextRun(at)?.getTime()
  if (following === undefined) return start + CRON.skewMs
  const gap = following - start
  return start + Math.min(CRON.skewMs, gap - Math.min(CRON.releaseMs, gap / 4))
}

/** Runs a cron's handler here and remembers how it went. A failure is logged, never thrown. */
async function runOnce(registry: Registry, entry: CronEntry): Promise<void> {
  try {
    await runJob(registry, entry.job, undefined)
    entry.lastRun = { at: new Date(), outcome: 'ok' }
    countEnd(registry, entry.name, 'done')
  } catch (error) {
    entry.lastRun = {
      at: new Date(),
      outcome: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }
    countEnd(registry, entry.name, 'failed')
  }
}

/** When a cron runs next, or `null` when it never does again. */
export const nextRunOf = (entry: Pick<CronEntry, 'expression' | 'timezone'>): Date | null =>
  parse(entry.expression, entry.timezone).nextRun()

/**
 * Runs a cron now, on top of its schedule (`background.runCron`): through the queue that schedules
 * it, or here, in the background, behind the same lock an occurrence takes.
 */
export async function runCronNow(registry: Registry, entry: CronEntry): Promise<void> {
  const queue = getProvider(registry, Queue)
  if (queue?.schedule) {
    await queue.add(entry.name, null, { retry: entry.job.retry })
    return
  }
  const state = cronsOf(registry)
  const database = getProvider(registry, Database)
  const work = database?.tryLock
    ? database
        .tryLock(`temenos:cron:${entry.name}`, () => runOnce(registry, entry))
        .then((ran) => {
          if (!ran)
            registry.logger.warn('cron not run by hand: it is running already', {
              cron: entry.name,
            })
        })
        .catch((error: unknown) => {
          registry.logger.error('cron lock failed; not run', { cron: entry.name, err: error })
        })
    : runOnce(registry, entry)
  track(state, work)
}

/** Runs one occurrence: behind a lock when a database provider can give one, so one instance runs it. */
async function occur(registry: Registry, entry: CronEntry, at: Date, pattern: Cron): Promise<void> {
  const state = cronsOf(registry)
  const run = () => runOnce(registry, entry)
  const database = getProvider(registry, Database)
  if (!database?.tryLock) {
    if (!state.warnedNoLock) {
      state.warnedNoLock = true
      registry.logger.warn(
        'cron has no lock: with no queue and no database plugin, every instance of the app runs every occurrence. Add a queue plugin or a database plugin to run each once.',
      )
    }
    await run()
    return
  }
  try {
    const ran = await database.tryLock(`temenos:cron:${entry.name}`, async () => {
      await run()
      // keep the lock until the skew window has passed, but let it go before the next occurrence
      await pause(holdUntil(at, pattern) - Date.now())
    })
    if (!ran)
      registry.logger.debug('cron occurrence skipped: another instance has it', {
        cron: entry.name,
      })
  } catch (error) {
    registry.logger.error('cron lock failed; occurrence skipped', { cron: entry.name, err: error })
  }
}

/** Arms this instance's timer for the next occurrence of `entry`. */
function arm(registry: Registry, entry: CronEntry, pattern: Cron): void {
  const state = cronsOf(registry)
  if (state.stopped) return
  const next = pattern.nextRun()
  if (!next) return
  const wait = next.getTime() - Date.now()
  const timer = setTimeout(
    () => {
      state.timers.delete(timer)
      if (state.stopped) return
      if (Date.now() < next.getTime()) return arm(registry, entry, pattern) // a long wait, in steps
      // arm the following occurrence first, so a long run never delays it
      arm(registry, entry, pattern)
      track(state, occur(registry, entry, next, pattern))
    },
    Math.min(Math.max(0, wait), CRON.maxWaitMs),
  )
  timer.unref?.()
  state.timers.add(timer)
}

/** Starts a cron that no queue provider schedules: a timer on this instance, behind a lock. */
async function bindCron(registry: Registry, entry: CronEntry): Promise<void> {
  const queue = getProvider(registry, Queue)
  // a queue that cannot schedule (no cron in the broker) leaves the cron to the timer and database lock
  if (queue?.schedule) {
    if (entry.boundTo === queue) return
    entry.boundTo = queue
    // the queue schedules it once per slot across instances, and retries a failed run
    await queue.process(
      entry.name,
      (_payload, run) => runJob(registry, entry.job, undefined, run),
      {
        retry: entry.job.retry,
      },
    )
    await queue.schedule(entry.name, entry.expression, {
      ...(entry.timezone && { timezone: entry.timezone }),
    })
    return
  }
  if (entry.boundTo === registry) return
  entry.boundTo = registry
  arm(registry, entry, parse(entry.expression, entry.timezone))
}

/** Stops this instance's cron timers and lets running occurrences finish. Part of shutdown. */
export async function stopCrons(registry: Registry): Promise<void> {
  const state = cronsOf(registry)
  state.stopped = true
  for (const timer of state.timers) clearTimeout(timer)
  state.timers.clear()
  while (state.inflight.size > 0) await Promise.allSettled([...state.inflight])
}

/** What `cron()` returns: add it with `.use()`. */
export interface CronDefinition {
  readonly cronName: string
}

/** Options of `cron`. */
export interface CronOptions {
  /** IANA time zone the expression is read in, such as `'Asia/Kolkata'`. Default UTC. */
  timezone?: string
}

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
let cronId = 0

/**
 * Runs `handler` on a schedule, once across all instances of the app. Add the result with `.use()`.
 * The expression has 5 fields (minute hour day month weekday), or 6 with seconds first.
 *
 * With a queue plugin (`@temenosjs/pg-boss`) the queue schedules it, so each occurrence runs once and
 * a failure is retried. Without one, every instance keeps its own timer and takes a Postgres
 * advisory lock for the occurrence: one runs it and the others skip, as long as their clocks agree
 * to within a few seconds (less than the interval, for a cron more often than every 5 seconds). A run longer than the interval makes the next occurrence skip.
 *
 * @example
 * import { cron } from 'temenos'
 *
 * export const dailySchedule = cron('daily-schedule', '0 6 * * *', async () => { ... },
 *   { timezone: 'Asia/Kolkata' })
 */
export function cron(
  name: string,
  expression: string,
  handler: () => unknown,
  options: CronOptions = {},
) {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `cron('${name}'): the name must be lower-case words joined by dots or dashes, such as 'daily-schedule'.`,
    )
  }
  try {
    parse(expression, options.timezone).nextRun()
  } catch (error) {
    throw new TemenosConfigError(
      `cron('${name}', '${expression}'): ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const token = {}
  const start = async (registry: Registry | undefined) => {
    if (!registry) return
    const state = cronsOf(registry)
    const existing = state.crons.get(name)
    if (existing) {
      if ((existing as CronEntry & { token?: object }).token === token) {
        // the same cron, started again: bind it to the queue in use now (a new testApp() of the
        // same app brings a new fake queue); binding to a queue it is already bound to does nothing
        await registry.startQueue.catch(() => undefined)
        return bindCron(registry, existing)
      }
      throw new TemenosConfigError(
        `Two crons are named '${name}'. Cron names must be unique in an app.`,
      )
    }
    if (jobsOf(registry).jobs.has(name)) {
      throw new TemenosConfigError(
        `A job and a cron are both named '${name}'. Give one another name.`,
      )
    }
    const job: JobEntry = {
      name,
      handler: handler as JobEntry['handler'],
      retry: DEFAULT_RETRY,
      boundTo: undefined,
    }
    const entry = Object.assign(
      { name, expression, timezone: options.timezone, job, boundTo: undefined },
      { token },
    ) as CronEntry
    state.crons.set(name, entry)
    await registry.startQueue.catch(() => undefined)
    await bindCron(registry, entry)
  }
  const plugin = new Elysia({ name: `temenos-cron:${name}#${++cronId}` })
    .onRequest(() => start(currentRegistry()))
    .onStart((app) => start(registryOf(app)))
  return Object.assign(plugin, { cronName: name }) as typeof plugin & CronDefinition
}
