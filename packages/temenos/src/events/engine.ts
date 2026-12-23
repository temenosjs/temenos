import { getAppConfig } from '../app/config'
import type { PendingEvent } from '../context'
import { sanitizeError } from '../logger/redact'
import { Database, ErrorTracker, type OutboxEntry, type OutboxStore } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'

/** Delivery settings (ADR-046). Fixed for now; an app option can follow when someone needs one. */
export const EVENTS = {
  /** How often an instance looks for events nobody has delivered (a crash, a failed listener). */
  relayIntervalMs: 5_000,
  /** How long a claimed event is reserved; after this another instance may take it. */
  leaseMs: 60_000,
  /** Events taken per look. */
  batch: 25,
  /** Tries before an event becomes a dead letter. */
  maxAttempts: 8,
  /** First retry after this long, doubling each time up to the cap. */
  backoffBaseMs: 10_000,
  backoffCapMs: 3_600_000,
  /** Longest wait between tries to hand a message to the broker (they never give up). */
  publishRetryCapMs: 30_000,
  /** Longest a commit waits for its jobs to reach the queue; the outbox has them either way. */
  jobWaitMs: 1_000,
  /** How often an instance deletes delivered events that are past their keep time (ADR-155). */
  pruneIntervalMs: 3_600_000,
  /** The first look after a start, so apps that restart often get to it too. */
  firstPruneMs: 60_000,
  /** Rows deleted per statement, so a first run on a big table holds no long lock. */
  pruneBatch: 1_000,
} as const

/** How long to wait before the next try, after `attempts` tries have failed. */
export function backoffMs(attempts: number): number {
  return Math.min(EVENTS.backoffBaseMs * 2 ** Math.max(0, attempts - 1), EVENTS.backoffCapMs)
}

export interface Listener {
  /** Stable name, so a retry skips listeners that already handled the event. */
  readonly key: string
  readonly handler: (payload: never) => unknown
  /** Never given up on: retried until it succeeds (handing a message to the broker). */
  readonly persistent?: boolean
}

/** Per-app event state. */
export interface EventsState {
  readonly listeners: Map<string, Listener[]>
  readonly inflight: Set<Promise<unknown>>
  timer: ReturnType<typeof setInterval> | undefined
  ticking: boolean
  pruning: boolean
  /** When this instance next deletes old delivered events (ms since the epoch). */
  nextPrune: number
  stopped: boolean
  warnedMemory: boolean
  /** Run first when the events stop (closing broker subscriptions). */
  readonly beforeStop: Array<() => Promise<void>>
  /** Told of committed events in commit order, before their delivery starts (ordered publishing). */
  committed: ((entries: readonly PendingEvent[]) => void) | undefined
}

const states = new WeakMap<Registry, EventsState>()

export function eventsOf(registry: Registry): EventsState {
  let state = states.get(registry)
  if (!state) {
    state = {
      listeners: new Map(),
      inflight: new Set(),
      timer: undefined,
      ticking: false,
      pruning: false,
      nextPrune: 0,
      stopped: false,
      warnedMemory: false,
      beforeStop: [],
      committed: undefined,
    }
    states.set(registry, state)
    const own = state
    // started again after a shutdown: the relay runs again while listeners exist
    registry.reopen.push(() => {
      own.stopped = false
      if (own.listeners.size > 0) startRelay(registry)
    })
  }
  return state
}

export const storeOf = (registry: Registry): OutboxStore | undefined =>
  getProvider(registry, Database)?.outbox

/** Keeps a promise in the in-flight set, so shutdown and tests can wait for it. */
function track(state: EventsState, work: Promise<unknown>): void {
  state.inflight.add(work)
  void work.finally(() => state.inflight.delete(work))
}

interface Delivery {
  done: string[]
  failures: { key: string; error: unknown }[]
}

/** Runs every listener of an event that has not handled it yet, each isolated from the others. */
async function runListeners(
  registry: Registry,
  entry: Pick<PendingEvent, 'id' | 'name' | 'payload' | 'requestId' | 'userId' | 'tenantId'>,
  alreadyDone: readonly string[],
): Promise<Delivery> {
  const listeners = eventsOf(registry).listeners.get(entry.name) ?? []
  const done = [...alreadyDone]
  const failures: Delivery['failures'] = []
  const tracker = getProvider(registry, ErrorTracker)
  await Promise.all(
    listeners
      .filter((listener) => !alreadyDone.includes(listener.key))
      .map((listener) =>
        runBound(registry, { ...entry, event: entry, work: `event ${entry.name}` }, async () => {
          try {
            await (listener.handler as (payload: unknown) => unknown)(entry.payload)
            done.push(listener.key)
          } catch (error) {
            failures.push({ key: listener.key, error })
            const err = error instanceof Error ? error : new Error(String(error))
            registry.logger
              .child({ requestId: entry.requestId ?? undefined })
              .error('event listener failed', { event: entry.name, listener: listener.key, err })
            try {
              tracker?.capture(sanitizeError(err), { event: entry.name, listener: listener.key })
            } catch (trackerError) {
              registry.logger.error('error tracker failed', { err: trackerError })
            }
          }
        }),
      ),
  )
  return { done, failures }
}

/** Delivers from memory, with no retry: used when the app has no durable outbox. */
function deliverFromMemory(registry: Registry, entries: readonly PendingEvent[]): void {
  const state = eventsOf(registry)
  if (!state.warnedMemory && process.env.NODE_ENV === 'production') {
    state.warnedMemory = true
    registry.logger.warn(
      'events are delivered from memory only: one that is not delivered before a crash or restart is lost, and a failed listener is not retried. Add an outbox table (outboxTable() from @temenosjs/drizzle) to make events durable.',
    )
  }
  for (const entry of entries) track(state, runListeners(registry, entry, []))
}

/** When a message for the broker was emitted (they are handed over oldest first, ADR-112). */
const emittedAt = (entry: OutboxEntry): string =>
  entry.name === 'temenos.publish'
    ? String((entry.payload as { occurredAt?: unknown } | null)?.occurredAt ?? '')
    : ''

/** Delivers events a store has leased, then records the outcome of each. */
async function deliverClaimed(
  registry: Registry,
  store: OutboxStore,
  claimed: readonly OutboxEntry[],
): Promise<void> {
  const ordered = [...claimed].sort((a, b) => emittedAt(a).localeCompare(emittedAt(b)))
  await Promise.all(
    ordered.map(async (entry) => {
      const { done, failures } = await runListeners(registry, entry, entry.done)
      try {
        if (failures.length === 0) return await store.complete(entry.id)
        const error = failures
          .map((f) => `${f.key}: ${f.error instanceof Error ? f.error.message : String(f.error)}`)
          .join('; ')
        const listeners = eventsOf(registry).listeners.get(entry.name) ?? []
        const persistent = failures.every(
          (f) => listeners.find((l) => l.key === f.key)?.persistent === true,
        )
        if (persistent) {
          // a message for the broker is kept until the broker has it: an outage loses nothing
          return await store.retry(entry.id, {
            done,
            error,
            retryAt: new Date(
              Date.now() + Math.min(backoffMs(entry.attempts), EVENTS.publishRetryCapMs),
            ),
          })
        }
        if (entry.attempts >= EVENTS.maxAttempts) {
          registry.logger.error('event gave up after repeated failures', {
            event: entry.name,
            id: entry.id,
            attempts: entry.attempts,
          })
          return await store.fail(entry.id, { done, error })
        }
        await store.retry(entry.id, {
          done,
          error,
          retryAt: new Date(Date.now() + backoffMs(entry.attempts)),
        })
      } catch (storeError) {
        // the lease will expire and the event will be claimed again: at-least-once holds
        registry.logger.error('could not record an event outcome', {
          event: entry.name,
          id: entry.id,
          err: storeError,
        })
      }
    }),
  )
}

/** Claims and delivers specific events (the fast path right after a commit). */
async function deliverStored(
  registry: Registry,
  store: OutboxStore,
  entries: readonly PendingEvent[],
): Promise<void> {
  const names = [...eventsOf(registry).listeners.keys()]
  try {
    const claimed = await store.claim({
      names,
      ids: entries.map((e) => e.id),
      limit: entries.length,
      leaseMs: EVENTS.leaseMs,
    })
    await deliverClaimed(registry, store, claimed)
  } catch (error) {
    // the relay will pick them up
    registry.logger.error('could not deliver events right after commit; the relay will retry', {
      err: error,
    })
  }
}

/** Writes events in the open transaction, just before it commits. */
export async function persistEvents(
  registry: Registry,
  tx: unknown,
  entries: readonly PendingEvent[],
): Promise<void> {
  const store = storeOf(registry)
  if (!store) return
  for (const entry of entries) await store.write(tx, entry)
}

/** The outbox name of a job added inside `transaction()`, waiting for the commit (ADR-154). */
export const JOB_EVENT = 'temenos.job'

/**
 * Delivers events of a transaction that has committed. Resolves once the jobs it added are in the
 * queue (or kept for a retry), so `await transaction()` returns with them added, as when
 * `queue.add` ran inline; listeners of events still run after the response. A queue that does not
 * answer holds the caller for a second at most: the jobs are safe in the outbox (ADR-155).
 */
export function afterCommit(registry: Registry, entries: readonly PendingEvent[]): Promise<void> {
  if (entries.length === 0) return Promise.resolve()
  eventsOf(registry).committed?.(entries)
  const store = storeOf(registry)
  if (!store) {
    deliverFromMemory(registry, entries)
    return Promise.resolve()
  }
  const jobs = entries.filter((entry) => entry.name === JOB_EVENT)
  const rest = jobs.length === 0 ? entries : entries.filter((entry) => entry.name !== JOB_EVENT)
  if (rest.length > 0) track(eventsOf(registry), deliverStored(registry, store, rest))
  if (jobs.length === 0) return Promise.resolve()
  const work = deliverStored(registry, store, jobs)
  track(eventsOf(registry), work)
  let timer: ReturnType<typeof setTimeout> | undefined
  const enough = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, EVENTS.jobWaitMs)
  })
  return Promise.race([work, enough]).finally(() => clearTimeout(timer))
}

/** Delivers an event emitted outside any transaction: written on its own, then delivered. */
export function dispatchNow(registry: Registry, entry: PendingEvent): void {
  const state = eventsOf(registry)
  state.committed?.([entry])
  const store = storeOf(registry)
  if (!store) {
    deliverFromMemory(registry, [entry])
    return
  }
  track(
    state,
    (async () => {
      try {
        await store.write(undefined, entry)
      } catch (error) {
        registry.logger.error('could not write an event to the outbox; delivering from memory', {
          event: entry.name,
          err: error,
        })
        return deliverFromMemory(registry, [entry])
      }
      await deliverStored(registry, store, [entry])
    })(),
  )
}

/** One look at the outbox: claims what is due and delivers it. Also what the timer runs. */
export async function relayOnce(registry: Registry): Promise<number> {
  const state = eventsOf(registry)
  const store = storeOf(registry)
  const names = [...state.listeners.keys()]
  if (state.stopped || state.ticking || !store || names.length === 0) return 0
  state.ticking = true
  try {
    const claimed = await store.claim({ names, limit: EVENTS.batch, leaseMs: EVENTS.leaseMs })
    if (claimed.length > 0) await deliverClaimed(registry, store, claimed)
    return claimed.length
  } catch (error) {
    registry.logger.error('event relay failed', { err: error })
    return 0
  } finally {
    state.ticking = false
  }
}

/**
 * Deletes delivered events older than the app keeps them (`createApp({ outbox: { keep } })`), a
 * batch at a time. No lock across instances: the deletes are safe side by side, and holding one
 * would take a second connection from the pool. Returns how many went.
 */
export async function pruneOutbox(registry: Registry): Promise<number> {
  const state = eventsOf(registry)
  const store = storeOf(registry)
  const { keepMs } = getAppConfig(registry.app).outbox
  if (state.stopped || state.pruning || !store?.prune || keepMs === undefined) return 0
  state.pruning = true
  const olderThan = new Date(Date.now() - keepMs)
  let total = 0
  try {
    while (!state.stopped) {
      const gone = await store.prune({ olderThan, limit: EVENTS.pruneBatch })
      total += gone
      if (gone < EVENTS.pruneBatch) break
      await Bun.sleep(10) // leaves room for requests between batches
    }
  } catch (error) {
    registry.logger.error('could not delete old delivered events from the outbox', { err: error })
  } finally {
    state.pruning = false
  }
  return total
}

/** Runs from the relay's timer. The spread keeps instances from pruning at the same moment. */
function pruneWhenDue(registry: Registry, state: EventsState): void {
  if (Date.now() < state.nextPrune) return
  state.nextPrune = Date.now() + EVENTS.pruneIntervalMs * (0.9 + Math.random() * 0.2)
  track(state, pruneOutbox(registry))
}

/** Starts this instance's relay: it finds events whose delivery was lost or failed. */
export function startRelay(registry: Registry): void {
  const state = eventsOf(registry)
  if (state.timer || state.stopped) return
  state.nextPrune = Date.now() + EVENTS.firstPruneMs * (1 + Math.random())
  state.timer = setInterval(() => {
    track(state, relayOnce(registry))
    pruneWhenDue(registry, state)
  }, EVENTS.relayIntervalMs)
  state.timer.unref?.()
}

/** Waits until every delivery in flight has finished (tests, shutdown). */
export async function settleEvents(registry: Registry): Promise<void> {
  const state = eventsOf(registry)
  while (state.inflight.size > 0) await Promise.allSettled([...state.inflight])
}

/** Stops the relay and lets deliveries in flight finish. Part of shutdown. */
export async function stopEvents(registry: Registry): Promise<void> {
  const state = eventsOf(registry)
  state.stopped = true
  // stop taking messages from the broker first, so what is in flight can finish
  for (const hook of state.beforeStop.splice(0)) {
    try {
      await hook()
    } catch (error) {
      registry.logger.error('could not stop a broker subscription', { err: error })
    }
  }
  if (state.timer) clearInterval(state.timer)
  state.timer = undefined
  await settleEvents(registry)
}
