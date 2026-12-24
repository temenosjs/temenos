import type { TSchema } from '@sinclair/typebox'
import { getContext, onCommit, withTenant } from '../context'
import { activeTransaction, rawClient } from '../database/database'
import { transaction } from '../database/transaction'
import { TemenosConfigError } from '../errors/config-error'
import { addListener } from '../events'
import { untrustedMessageOf } from '../events/broker'
import { eventsOf } from '../events/engine'
import type { EventDefinition } from '../events/index'
import {
  Database,
  type SagaLogEntry,
  type SagaRecord,
  type SagaStatus,
  type SagaStore,
} from '../plugins/contracts'
import { getProvider, type Registry, warnOnce } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import { memorySagaStore } from './memory'

/** How sagas are run (ADR-114). Fixed for now, like the events' settings. */
export const SAGAS = {
  /** How long an instance owns a saga it is running; renewed while a step runs. */
  leaseMs: 30_000,
  /** How often an instance looks for sagas that are due (a crash, a retry, a timeout). */
  sweepMs: 5_000,
  /** Sagas taken per look. */
  batch: 25,
  /** Tries of a step after the first, unless the step says otherwise. */
  retries: 3,
  /** First retry after this long, doubling each time up to the cap. */
  backoffBaseMs: 1_000,
  backoffCapMs: 60_000,
  /** Tries of an undo before the saga stops as `failed` and needs a person. */
  undoAttempts: 10,
  /** History lines kept per saga. */
  logSize: 50,
}

/** An event a step waits for, and how to tell that it is this saga's. */
export interface WaitDefinition {
  readonly event: EventDefinition
  readonly match?: (payload: never, input: never) => boolean
  readonly reason?: (payload: never, input: never) => string
}

/**
 * Why a `failOn` event failed its step: `reason(payload, input)` when the wait has one, else the
 * event's own `reason` or `message` field when it has a text one, else its data as JSON, so the
 * saga's error (and `onUndone`) says why, not only which event came.
 */
function refusalReason(
  step: string,
  wait: WaitDefinition,
  payload: unknown,
  input: unknown,
): string {
  const head = `${step}: ${wait.event.name}`
  let why: string | undefined
  try {
    why = wait.reason?.(payload as never, input as never)
  } catch {
    why = undefined
  }
  if (typeof why !== 'string' || why === '') {
    const data = payload as Record<string, unknown> | null
    const own = data && typeof data === 'object' ? (data.reason ?? data.message) : undefined
    if (typeof own === 'string' && own !== '') why = own
    else if (payload !== undefined && payload !== null) {
      const json = JSON.stringify(payload)
      why = json.length > 300 ? `${json.slice(0, 299)}…` : json
    }
  }
  return why ? `${head}: ${why}` : `${head} arrived`
}

export interface StepDefinition {
  readonly name: string
  readonly run: (input: never, ctx: never) => unknown
  readonly undo?: (input: never, result: never, ctx: never) => unknown
  readonly waitFor?: WaitDefinition
  readonly failOn?: WaitDefinition
  readonly retries: number
}

export interface SagaDefinition {
  readonly name: string
  readonly input: TSchema
  readonly timeoutMs: number | undefined
  readonly steps: StepDefinition[]
  /** Runs once every step finished, before the saga is stored as `done`. */
  onDone?: (input: never, results: never, ctx: { sagaId: string }) => unknown
  /** Runs once every finished step was undone, before the saga is stored as `compensated`. */
  onUndone?: (input: never, reason: string, ctx: { sagaId: string }) => unknown
}

/** Thrown by `ctx.fail()`: the step failed for good, so the saga undoes without more tries. */
export class SagaStepFailed extends Error {
  override readonly name = 'SagaStepFailed'
}

/** Another instance took the saga over (this one's lease ran out): stop without writing. */
class LeaseLost extends Error {}

export const FINISHED: readonly SagaStatus[] = ['done', 'compensated', 'failed']

/**
 * A failure injected into a step by `runSaga()` (tests only): `'error'` throws on every try (the
 * retries run out, then the saga is undone), `'error-once'` throws on the first try only (the
 * retry succeeds), `'fail'` calls `ctx.fail` (undone at once, no retry), `'undo-error'` throws from
 * the step's undo on every try (the saga stops as `failed`).
 */
export type StepFault = 'error' | 'error-once' | 'fail' | 'undo-error'

/** Faults injected per saga, by step name. */
export const stepFaults = new WeakMap<SagaDefinition, Map<string, StepFault>>()

function injected(definition: SagaDefinition, step: string, undoing: boolean, attempts: number) {
  const fault = stepFaults.get(definition)?.get(step)
  if (!fault) return
  if (undoing) {
    if (fault === 'undo-error') throw new Error(`fault injected into the undo of step '${step}'`)
    return
  }
  if (fault === 'fail') throw new SagaStepFailed(`fault injected into step '${step}'`)
  if (fault === 'error' || (fault === 'error-once' && attempts === 0)) {
    throw new Error(`fault injected into step '${step}'`)
  }
}

interface SagaState {
  readonly definitions: Map<string, SagaDefinition>
  /** This instance, as a lease owner. */
  readonly owner: string
  readonly driving: Map<string, Promise<void>>
  readonly again: Set<string>
  readonly timers: Map<string, ReturnType<typeof setTimeout>>
  readonly attached: WeakSet<object>
  sweeper: ReturnType<typeof setInterval> | undefined
  memory: SagaStore | undefined
  stopped: boolean
  hooked: boolean
}

const states = new WeakMap<Registry, SagaState>()

export function sagaStateOf(registry: Registry): SagaState {
  let state = states.get(registry)
  if (!state) {
    state = {
      definitions: new Map(),
      owner: crypto.randomUUID(),
      driving: new Map(),
      again: new Set(),
      timers: new Map(),
      attached: new WeakSet(),
      sweeper: undefined,
      memory: undefined,
      stopped: false,
      hooked: false,
    }
    states.set(registry, state)
    const own = state
    // started again after a shutdown: sagas left running are picked up again
    registry.reopen.push(() => {
      own.stopped = false
      own.hooked = false
      if (own.definitions.size > 0) startSweeping(registry, own)
    })
  }
  return state
}

/** The app's saga store: the database plugin's table, or memory (lost on restart). */
export function storeOf(registry: Registry): { store: SagaStore; durable: boolean } {
  const durable = getProvider(registry, Database)?.sagas
  if (durable) return { store: durable, durable: true }
  const state = sagaStateOf(registry)
  if (process.env.NODE_ENV === 'production') {
    warnOnce(
      registry,
      'memory-sagas',
      'sagas are kept in memory only: a restart loses every saga that has not finished, and its completed steps are never undone. Add a saga table (sagaTable() from @temenosjs/drizzle).',
    )
  }
  state.memory ??= memorySagaStore()
  return { store: state.memory, durable: false }
}

/** The open transaction of the app's database in this context, if any. */
export function openTransaction(registry: Registry): unknown {
  const database = getProvider(registry, Database)
  return database ? activeTransaction(rawClient(database.client)) : undefined
}

/** True in the CLI's worker, which loads the app to look at it and must not run sagas. */
const inspecting = () =>
  (globalThis as Record<symbol, unknown>)[Symbol.for('temenos.inspecting')] === true

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const logged = (record: SagaRecord, entry: Omit<SagaLogEntry, 'at'>): SagaLogEntry[] =>
  [...record.log, { ...entry, at: new Date().toISOString() }].slice(-SAGAS.logSize)

/** Wait before try `attempts + 1` of a step, after `attempts` failed. */
export const sagaBackoffMs = (attempts: number) =>
  Math.min(SAGAS.backoffBaseMs * 2 ** Math.max(0, attempts - 1), SAGAS.backoffCapMs)

/**
 * Registers a saga with the app (when it starts, or on its first request): its waits listen to
 * their events, and this instance starts looking for sagas that are due.
 */
export function attachSaga(registry: Registry, definition: SagaDefinition): void {
  const state = sagaStateOf(registry)
  if (state.attached.has(definition)) return
  const existing = state.definitions.get(definition.name)
  if (existing && existing !== definition) {
    throw new TemenosConfigError(
      `Two sagas are named '${definition.name}' in this app. Give each saga its own name.`,
    )
  }
  state.attached.add(definition)
  state.definitions.set(definition.name, definition)
  for (const step of definition.steps) {
    for (const [wait, failed] of [
      [step.waitFor, false],
      [step.failOn, true],
    ] as const) {
      if (!wait) continue
      addListener(
        registry,
        wait.event,
        (payload) => received(registry, definition, step, wait, failed, payload),
        { name: `saga:${definition.name}:${step.name}:${failed ? 'failed' : 'done'}` },
        wait,
      )
    }
  }
  startSweeping(registry, state)
}

/** Looks for sagas that are due from now on, and at once for the ones a crash or restart left. */
function startSweeping(registry: Registry, state: SagaState): void {
  if (inspecting()) return
  hookStop(registry, state)
  if (!state.sweeper) {
    state.sweeper = setInterval(() => void sweep(registry), SAGAS.sweepMs)
    state.sweeper.unref?.()
  }
  // sagas a crash or a restart left behind are picked up as soon as the plugins have started
  // (the next turn: plugins added after this saga have queued their start by then)
  const events = eventsOf(registry)
  const work = new Promise((resolve) => setTimeout(resolve, 0))
    .then(() => registry.startQueue.catch(() => undefined))
    .then(() => sweep(registry))
    .then(() => checkChanged(registry, state))
  events.inflight.add(work)
  void work.finally(() => events.inflight.delete(work))
}

/**
 * Steps of a stored run, by name (ADR-135). A run stored before 1.7 has only positions: it is read
 * the way 1.6 read it (the steps before its position ran), with the step it waits on taken from
 * its log, which names it.
 */
export function tracked(record: SagaRecord, definition: SagaDefinition): SagaRecord {
  if (record.ran) return record
  const names = definition.steps.map((s) => s.name)
  const results = Object.keys(record.results)
  let stepName: string | null
  let ran: string[]
  if (record.status === 'compensating' || record.status === 'failed') {
    stepName = names[record.step] ?? null
    ran = names.slice(0, Math.max(0, record.step + 1))
  } else if (record.status === 'waiting') {
    stepName =
      [...record.log].reverse().find((l) => l.outcome === 'waiting')?.step ??
      names[record.step] ??
      null
    ran = [...results.filter((n) => n !== stepName), ...(stepName ? [stepName] : [])]
  } else {
    stepName = names[record.step] ?? null
    ran = results
  }
  return { ...record, stepName, ran }
}

const positionOf = (definition: SagaDefinition, name: string | null | undefined) =>
  name ? definition.steps.findIndex((s) => s.name === name) : -1

/**
 * The step to run after the ones in `ran`: the first step of the saga as it is now that comes
 * after the last step that ran and has not run itself. A step added later is run when the saga
 * gets to it; a step taken out is not.
 */
function nextStep(definition: SagaDefinition, ran: readonly string[]): number {
  const done = new Set(ran)
  let from = 0
  for (let i = ran.length - 1; i >= 0; i--) {
    const at = positionOf(definition, ran[i])
    if (at >= 0) {
      from = at + 1
      break
    }
  }
  for (let i = from; i < definition.steps.length; i++) {
    if (!done.has((definition.steps[i] as StepDefinition).name)) return i
  }
  return definition.steps.length
}

/** The run at step `at` of the saga as it is now (past the end: no step, it is done). */
const at = (definition: SagaDefinition, index: number) => ({
  step: index,
  stepName: definition.steps[index]?.name ?? null,
})

/** The run undoing its last step that ran (none: it is undone). */
const undoingLast = (definition: SagaDefinition, ran: readonly string[]) => {
  const last = ran.at(-1) ?? null
  return { ran: [...ran], stepName: last, step: positionOf(definition, last) }
}

/**
 * Runs of a saga whose steps changed while they were in flight (a deploy): says which, and moves
 * on a run that waits for a step that is no longer there (it is undone, see `drive`).
 */
async function checkChanged(registry: Registry, state: SagaState): Promise<void> {
  if (state.stopped) return
  try {
    const { store } = storeOf(registry)
    for (const definition of state.definitions.values()) {
      const names = new Set(definition.steps.map((s) => s.name))
      const runs = await store.list({
        name: definition.name,
        status: ['running', 'waiting', 'compensating'],
        limit: 1000,
      })
      for (const run of runs) {
        const record = tracked(run, definition)
        const current = record.status === 'compensating' ? [] : [record.stepName]
        const missing = [...new Set([...current, ...(record.ran ?? [])])].filter(
          (n): n is string => typeof n === 'string' && !names.has(n),
        )
        if (missing.length === 0) continue
        registry.logger.warn(
          `saga run started before its steps changed: ${missing.map((n) => `'${n}'`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} no longer in saga '${definition.name}'`,
          { saga: record.id, name: definition.name, status: record.status, missing },
        )
        if (record.status === 'waiting' && missing.includes(record.stepName as string)) {
          void kick(registry, record.id)
        }
      }
    }
  } catch (error) {
    registry.logger.error('could not check running sagas against their steps', { err: error })
  }
}

function hookStop(registry: Registry, state: SagaState): void {
  if (state.hooked) return
  state.hooked = true
  eventsOf(registry).beforeStop.push(async () => {
    state.stopped = true
    if (state.sweeper) clearInterval(state.sweeper)
    state.sweeper = undefined
    for (const timer of state.timers.values()) clearTimeout(timer)
    state.timers.clear()
    await Promise.allSettled([...state.driving.values()])
  })
}

/** One look for sagas that are due: a lease that ran out (a crash), a retry, a timeout. */
export async function sweep(registry: Registry): Promise<number> {
  const state = sagaStateOf(registry)
  if (state.stopped) return 0
  try {
    const { store } = storeOf(registry)
    const due = await store.due({ now: new Date(), limit: SAGAS.batch })
    for (const record of due) if (state.definitions.has(record.name)) kick(registry, record.id)
    return due.length
  } catch (error) {
    registry.logger.error('could not look for sagas that are due', { err: error })
    return 0
  }
}

/** Moves a saga on in the background (once per saga per instance at a time). */
export function kick(registry: Registry, id: string): Promise<void> {
  const state = sagaStateOf(registry)
  const running = state.driving.get(id)
  if (running) {
    state.again.add(id)
    return running
  }
  if (state.stopped) return Promise.resolve()
  const work = drive(registry, id)
    .catch((error: unknown) =>
      registry.logger.error('saga runner failed; it will be picked up again', {
        saga: id,
        err: error,
      }),
    )
    .finally(() => {
      state.driving.delete(id)
      if (state.again.delete(id)) void kick(registry, id)
    })
  state.driving.set(id, work)
  const events = eventsOf(registry)
  events.inflight.add(work)
  void work.finally(() => events.inflight.delete(work))
  return work
}

function wakeAt(registry: Registry, id: string, at: Date): void {
  const state = sagaStateOf(registry)
  const previous = state.timers.get(id)
  if (previous) clearTimeout(previous)
  const timer = setTimeout(
    () => {
      state.timers.delete(id)
      void kick(registry, id)
    },
    Math.max(0, at.getTime() - Date.now()),
  )
  timer.unref?.()
  state.timers.set(id, timer)
}

/** Runs a saga as far as it can go now: steps, a wait, undos, or nothing (another instance has it). */
async function drive(registry: Registry, id: string): Promise<void> {
  const state = sagaStateOf(registry)
  const { store, durable } = storeOf(registry)
  for (let turn = 0; turn < 10_000 && !state.stopped; turn++) {
    const stored = await store.get(id)
    if (!stored || FINISHED.includes(stored.status)) return
    const definition = state.definitions.get(stored.name)
    if (!definition) return
    const record = tracked(stored, definition)
    const now = Date.now()
    const wake = record.wakeAt?.getTime() ?? null
    if (
      record.leaseOwner !== null &&
      record.leaseOwner !== state.owner &&
      wake !== null &&
      wake > now
    )
      return // another instance is running it
    const timedOut = record.deadline !== null && record.deadline.getTime() <= now
    if (record.status === 'waiting') {
      if (positionOf(definition, record.stepName) < 0) {
        // the step it waits on was taken out of the saga: its reply has nowhere to go
        const reason = `step '${record.stepName}' was taken out of the saga while the run waited on it`
        registry.logger
          .child({ requestId: record.requestId ?? undefined })
          .warn('saga run waits on a step that is no longer there; undoing it', {
            saga: id,
            name: definition.name,
            step: record.stepName,
          })
        await save(store, record, undefined, (r) => compensation(definition, r, reason))
        continue
      }
      if (!timedOut) {
        // its event moves it on; its timeout, when nothing does (also after a restart)
        if (record.deadline && !state.timers.has(id)) wakeAt(registry, id, record.deadline)
        return
      }
      // its run finished (the work was asked for), so it is undone too
      await save(store, record, undefined, (r) => compensation(definition, r, 'timed out'))
      continue
    }
    if (record.status === 'running' && timedOut) {
      // the step being run had not finished: only the ones that ran are undone
      await save(store, record, undefined, (r) => compensation(definition, r, 'timed out'))
      continue
    }
    if (record.leaseOwner === null && wake !== null && wake > now) {
      wakeAt(registry, id, new Date(wake)) // a retry, later
      return
    }
    // the step to run, by name: where it is in the saga now, or the next one if it was taken out
    let place: Partial<SagaRecord> = {}
    if (record.status === 'running') {
      const index = positionOf(definition, record.stepName)
      if (index < 0 || index !== record.step) {
        const next = index >= 0 ? index : nextStep(definition, record.ran ?? [])
        if (index < 0 && record.stepName) {
          registry.logger
            .child({ requestId: record.requestId ?? undefined })
            .warn('saga step is no longer in the saga; going on with the next one', {
              saga: id,
              name: definition.name,
              step: record.stepName,
              next: definition.steps[next]?.name ?? null,
            })
        }
        place = { ...at(definition, next), ...(index < 0 ? { attempts: 0 } : {}) }
      }
    }
    let leased: SagaRecord
    try {
      leased = await save(store, record, undefined, () => ({
        ...place,
        leaseOwner: state.owner,
        wakeAt: new Date(now + SAGAS.leaseMs),
      }))
    } catch (error) {
      if (error instanceof LeaseLost) continue
      throw error
    }
    if (leased.status === 'running' && leased.stepName === null) {
      await finish(registry, definition, store, durable, leased, 'done')
      return
    }
    if (leased.status === 'compensating' && (leased.ran ?? []).length === 0) {
      await finish(registry, definition, store, durable, leased, 'undone')
      return
    }
    try {
      await runStep(registry, definition, store, durable, leased)
    } catch (error) {
      if (!(error instanceof LeaseLost)) throw error
    }
  }
}

/**
 * The saga undoing the steps in `ran`, last first (steps without an undo are skipped). The step
 * that failed is not in it: only steps whose run finished are undone.
 */
function compensation(
  definition: SagaDefinition,
  record: SagaRecord,
  reason: string,
  ran: readonly string[] = record.ran ?? [],
): Partial<SagaRecord> {
  return {
    status: 'compensating',
    ...undoingLast(definition, ran),
    attempts: 0,
    error: reason,
    leaseOwner: null,
    wakeAt: new Date(),
    log: logged(record, {
      step: '',
      outcome: reason === 'timed out' ? 'timeout' : 'failed',
      error: reason,
    }),
  }
}

/**
 * Writes a change to the saga if this instance still runs it. `patch` is applied to the newest
 * stored state: when something else changed it in between (an event arrived), it is read again.
 */
async function save(
  store: SagaStore,
  base: SagaRecord,
  tx: unknown,
  patch: (record: SagaRecord) => Partial<SagaRecord>,
): Promise<SagaRecord> {
  let current = base
  for (let attempt = 0; attempt < 10; attempt++) {
    const next: SagaRecord = {
      ...current,
      ...patch(current),
      version: current.version + 1,
      updatedAt: new Date(),
    }
    if (await store.update(tx, next, current.version)) return next
    const fresh = await store.get(base.id)
    if (
      !fresh ||
      fresh.status !== base.status ||
      fresh.step !== base.step ||
      fresh.leaseOwner !== base.leaseOwner
    )
      throw new LeaseLost(`saga ${base.id} was moved on by someone else`)
    current =
      fresh.ran || !base.ran ? fresh : { ...fresh, stepName: base.stepName ?? null, ran: base.ran }
  }
  throw new LeaseLost(`saga ${base.id} kept changing while it was saved`)
}

/**
 * Ends a saga as `done` or `compensated`, after its `onDone` / `onUndone` hook, which runs in the
 * same transaction. A hook that throws is tried again later, like a step.
 */
async function finish(
  registry: Registry,
  definition: SagaDefinition,
  store: SagaStore,
  durable: boolean,
  leased: SagaRecord,
  outcome: 'done' | 'undone',
): Promise<void> {
  const log = registry.logger.child({ requestId: leased.requestId ?? undefined })
  const ctx = { sagaId: leased.id }
  const reason = leased.error ?? 'undone'
  const hook =
    outcome === 'done'
      ? definition.onDone &&
        (() => definition.onDone?.(leased.input as never, leased.results as never, ctx))
      : definition.onUndone && (() => definition.onUndone?.(leased.input as never, reason, ctx))
  const patch = (r: SagaRecord): Partial<SagaRecord> =>
    outcome === 'done'
      ? {
          status: 'done',
          leaseOwner: null,
          wakeAt: null,
          error: null,
          log: logged(r, { step: '', outcome: 'done' }),
        }
      : {
          status: 'compensated',
          leaseOwner: null,
          wakeAt: null,
          log: logged(r, { step: '', outcome: 'undone' }),
        }
  if (!hook) {
    await save(store, leased, undefined, patch)
  } else {
    const database = getProvider(registry, Database)
    const work = async () => {
      await hook()
      return save(store, leased, durable ? openTransaction(registry) : undefined, patch)
    }
    try {
      await runBound(registry, { requestId: leased.requestId, userId: leased.actor }, () => {
        const scoped = () => (database ? transaction(work) : work())
        return leased.tenantId ? withTenant(leased.tenantId, scoped) : scoped()
      })
    } catch (error) {
      if (error instanceof LeaseLost) throw error
      const attempts = leased.attempts + 1
      const hookName = outcome === 'done' ? 'onDone' : 'onUndone'
      log.warn(`saga ${hookName} failed; trying again`, {
        saga: leased.id,
        name: definition.name,
        attempt: attempts,
        err: error,
      })
      const retryAt = new Date(Date.now() + sagaBackoffMs(attempts))
      await save(store, leased, undefined, (r) => ({
        attempts,
        leaseOwner: null,
        wakeAt: retryAt,
        log: logged(r, { step: hookName, outcome: 'retry', error: errorText(error) }),
      }))
      wakeAt(registry, leased.id, retryAt)
      return
    }
  }
  if (outcome === 'done') log.info('saga finished', { saga: leased.id, name: definition.name })
  else log.warn('saga undone', { saga: leased.id, name: definition.name, reason })
}

/** Runs the current step (or its undo), with its progress written in the same transaction. */
async function runStep(
  registry: Registry,
  definition: SagaDefinition,
  store: SagaStore,
  durable: boolean,
  leased: SagaRecord,
): Promise<void> {
  const undoing = leased.status === 'compensating'
  const name = undoing ? (leased.ran ?? []).at(-1) : leased.stepName
  const step = definition.steps.find((s) => s.name === name)
  if (!step) {
    // undoing a step that was taken out of the saga after it ran: its undo is gone
    registry.logger
      .child({ requestId: leased.requestId ?? undefined })
      .error(
        'saga step is no longer in the saga, so its undo cannot run: check what it did by hand',
        { saga: leased.id, name: definition.name, step: name },
      )
    await save(store, leased, undefined, (r) => ({
      ...undoingLast(definition, (r.ran ?? []).slice(0, -1)),
      attempts: 0,
      log: logged(r, {
        step: name ?? '',
        outcome: 'failed',
        error: 'no longer in the saga: its undo did not run',
      }),
    }))
    return
  }
  if (undoing && !step.undo) {
    await save(store, leased, undefined, (r) => ({
      ...undoingLast(definition, (r.ran ?? []).slice(0, -1)),
      attempts: 0,
    }))
    return
  }
  // renew the lease while the step runs, so no other instance takes the saga over
  let current = leased
  let renewing: Promise<unknown> = Promise.resolve()
  const heartbeat = setInterval(() => {
    renewing = renewing.then(async () => {
      try {
        current = await save(store, current, undefined, () => ({
          wakeAt: new Date(Date.now() + SAGAS.leaseMs),
        }))
      } catch (error) {
        registry.logger.warn('could not renew a saga lease', { saga: leased.id, err: error })
      }
    })
  }, SAGAS.leaseMs / 3)
  heartbeat.unref?.()
  const stopHeartbeat = async () => {
    clearInterval(heartbeat)
    await renewing
  }

  const ctx = {
    sagaId: leased.id,
    step: step.name,
    key: `${leased.id}:${step.name}${undoing ? ':undo' : ''}`,
    attempt: leased.attempts + 1,
    results: leased.results,
    fail(reason: string): never {
      throw new SagaStepFailed(reason)
    },
  }
  const input = leased.input as never
  const database = getProvider(registry, Database)
  const work = async () => {
    injected(definition, step.name, undoing, leased.attempts)
    const value = undoing
      ? await (step.undo as StepDefinition['undo'] & {})(
          input,
          leased.results[step.name] as never,
          ctx as never,
        )
      : await step.run(input, ctx as never)
    await stopHeartbeat()
    const tx = durable ? openTransaction(registry) : undefined
    return save(store, current, tx, (r) =>
      undoing ? undone(definition, r, step) : advanced(definition, r, step, value),
    )
  }
  const bound = () =>
    runBound(registry, { requestId: stepRequestId(leased), userId: leased.actor }, async () => {
      const scoped = () => (database ? transaction(work) : work())
      return leased.tenantId ? withTenant(leased.tenantId, scoped) : scoped()
    })
  let saved: SagaRecord
  try {
    saved = await bound()
  } catch (error) {
    await stopHeartbeat()
    if (error instanceof LeaseLost) throw error
    await failed(registry, definition, store, current, step, undoing, error)
    return
  }
  if (saved.status === 'waiting') {
    registry.logger.debug('saga waits for an event', { saga: leased.id, step: step.name })
    if (saved.wakeAt) wakeAt(registry, saved.id, saved.wakeAt)
  }
}

function undone(
  definition: SagaDefinition,
  record: SagaRecord,
  step: StepDefinition,
): Partial<SagaRecord> {
  const ran = [...(record.ran ?? [])]
  const last = ran.lastIndexOf(step.name)
  if (last >= 0) ran.splice(last, 1)
  return {
    ...undoingLast(definition, ran),
    attempts: 0,
    log: logged(record, { step: step.name, outcome: 'undone' }),
  }
}

/** After a step's run: the next step, or a wait (unless its event already came). */
function advanced(
  definition: SagaDefinition,
  record: SagaRecord,
  step: StepDefinition,
  value: unknown,
): Partial<SagaRecord> {
  const before = record.ran ?? []
  const ran = [...before, step.name]
  if (!step.waitFor) {
    return {
      ...at(definition, nextStep(definition, ran)),
      ran,
      attempts: 0,
      error: null,
      results: { ...record.results, [step.name]: JSON.parse(JSON.stringify(value ?? null)) },
      log: logged(record, { step: step.name, outcome: 'done' }),
    }
  }
  const early = record.received
  if (early && early.step === record.step) {
    return early.failed
      ? { ...compensation(definition, record, early.reason, before), received: null }
      : {
          ...at(definition, nextStep(definition, ran)),
          ran,
          attempts: 0,
          error: null,
          received: null,
          results: { ...record.results, [step.name]: early.payload },
          log: logged(record, { step: step.name, outcome: 'received' }),
        }
  }
  return {
    status: 'waiting',
    ran,
    attempts: 0,
    error: null,
    leaseOwner: null,
    wakeAt: record.deadline,
    log: logged(record, { step: step.name, outcome: 'waiting' }),
  }
}

/** A step (or undo) threw: try it again later, undo the saga, or stop it for a person. */
async function failed(
  registry: Registry,
  definition: SagaDefinition,
  store: SagaStore,
  record: SagaRecord,
  step: StepDefinition,
  undoing: boolean,
  error: unknown,
): Promise<void> {
  const reason = errorText(error)
  const attempts = record.attempts + 1
  const log = registry.logger.child({ requestId: record.requestId ?? undefined })
  const fields = { saga: record.id, name: definition.name, step: step.name, attempt: attempts }
  if (undoing) {
    if (attempts >= SAGAS.undoAttempts) {
      log.error('saga undo gave up; the saga needs a person (tmn sagas show)', {
        ...fields,
        err: error,
      })
      await save(store, record, undefined, (r) => ({
        status: 'failed',
        attempts,
        error: `${step.name} undo: ${reason}`,
        leaseOwner: null,
        wakeAt: null,
        log: logged(r, { step: step.name, outcome: 'failed', error: reason }),
      }))
      return
    }
  } else if (error instanceof SagaStepFailed || attempts > step.retries) {
    log.warn('saga step failed; undoing the saga', { ...fields, err: error })
    await save(store, record, undefined, (r) => ({
      ...compensation(definition, r, `${step.name}: ${reason}`),
      log: logged(r, { step: step.name, outcome: 'failed', error: reason }),
    }))
    return
  }
  log.warn(`saga ${undoing ? 'undo' : 'step'} failed; trying again`, { ...fields, err: error })
  const retryAt = new Date(Date.now() + sagaBackoffMs(attempts))
  await save(store, record, undefined, (r) => ({
    attempts,
    error: reason,
    leaseOwner: null,
    wakeAt: retryAt,
    log: logged(r, { step: step.name, outcome: 'retry', error: reason }),
  }))
  wakeAt(registry, record.id, retryAt)
}

/**
 * The saga ids of a running request: a step's work runs as request `saga:<id>:<step name>`. Runs
 * started before 1.7 used the step's position (`saga:<id>:1`); replies to those still arrive.
 */
const SAGA_REQUEST = /(?:^|\.)saga:([A-Za-z0-9._-]+):([a-z][a-z0-9.-]*|\d+)$/

/**
 * The request id a step runs under: the id of the request that started the saga, then
 * `saga:<id>:<step>`, which correlates the step's reply. Every message a step sends carries it, so
 * one id (the `POST /orders` one) finds the whole flow in every service's log. Kept within the 128
 * characters an `x-request-id` may have, so calls to other services keep it too.
 */
function stepRequestId(record: Pick<SagaRecord, 'id' | 'step' | 'stepName' | 'requestId'>): string {
  const own = `saga:${record.id}:${record.stepName ?? record.step}`
  // a saga started by another saga's step keeps the first request's id, not a chain of steps
  const origin = (record.requestId ?? '').replace(SAGA_REQUEST, '')
  const room = 128 - own.length - 1
  return origin && room > 0 ? `${origin.slice(0, room)}.${own}` : own
}

/** An event a step waits for (or fails on) arrived: moves the waiting saga on. */
async function received(
  registry: Registry,
  definition: SagaDefinition,
  step: StepDefinition,
  wait: WaitDefinition,
  failedOn: boolean,
  payload: unknown,
): Promise<void> {
  // A step is answered only by an event of this process or by a message a service of the system
  // signed: anyone who can write to the broker could otherwise complete or fail any step.
  const unsigned = untrustedMessageOf(getContext())
  if (unsigned) {
    registry.logger.error(
      'saga reply ignored: the message is not signed by this system (SERVICE_SECRET)',
      { saga: definition.name, step: step.name, topic: unsigned.topic, id: unsigned.id },
    )
    return
  }
  const { store, durable } = storeOf(registry)
  const requestId = getContext()?.requestId ?? ''
  const correlated = SAGA_REQUEST.exec(requestId)
  const matches = (record: SagaRecord) =>
    !wait.match || (wait.match as (p: unknown, i: unknown) => boolean)(payload, record.input)
  // the reply names its step; one from before 1.7 names a position, of the saga as it was then:
  // it is this step when the run waits on this step (its log says so), or sits at that position
  const forThisStep = (record: SagaRecord, named: string) =>
    named === step.name ||
    (/^\d+$/.test(named) &&
      (record.stepName === step.name || definition.steps[Number(named)]?.name === step.name))
  let candidates: SagaRecord[]
  const found = correlated ? await store.get(correlated[1] as string) : undefined
  const own = found && found.name === definition.name ? tracked(found, definition) : undefined
  if (correlated && own && forThisStep(own, correlated[2] as string)) {
    candidates = matches(own) ? [own] : []
  } else if (wait.match) {
    candidates = (
      await store.list({ name: definition.name, status: ['running', 'waiting'], limit: 1000 })
    )
      .map((r) => tracked(r, definition))
      .filter((r) => r.stepName === step.name && matches(r))
  } else return
  const tx = durable ? openTransaction(registry) : undefined
  for (const candidate of candidates) {
    if (!failedOn && (await lateReply(store, tx, definition, step, payload, candidate))) continue
    const moved = await arrive(store, tx, definition, step, wait, failedOn, payload, candidate)
    if (!moved) continue
    const id = candidate.id
    if (!onCommit(() => void kick(registry, id))) void kick(registry, id)
  }
}

/** Why a late undo is in the log: the step's reply came after the saga gave up on it. */
const LATE_REPLY = 'its reply arrived after the saga gave up on the step'

/**
 * A step's reply came after the saga stopped waiting for it (it timed out, or a later failure
 * undid it). The work behind the reply happened, such as a charge that ran once the service was
 * back, so it is undone now, with the reply as the step's result. This runs in the listener: when
 * the undo throws, the message is retried and then dead-lettered like any other. `true` when the
 * reply was taken care of here (undone, queued for the undo still to come, or already undone).
 */
async function lateReply(
  store: SagaStore,
  tx: unknown,
  definition: SagaDefinition,
  step: StepDefinition,
  payload: unknown,
  first: SagaRecord,
): Promise<boolean> {
  let record: SagaRecord | undefined = first
  let undid = false
  for (let attempt = 0; attempt < 10 && record; attempt++) {
    const gaveUp =
      record.status === 'compensating' ||
      record.status === 'compensated' ||
      record.status === 'failed'
    if (!gaveUp) return false
    // its result is known: a reply that came in time, or a late one already taken care of
    if (Object.hasOwn(record.results, step.name)) return true
    const result = JSON.parse(JSON.stringify(payload ?? null))
    if (record.status === 'compensating' && (record.ran ?? []).includes(step.name)) {
      // the undos have not reached this step yet: it is undone with this result when they do
      const next = {
        ...record,
        results: { ...record.results, [step.name]: result },
        version: record.version + 1,
        updatedAt: new Date(),
      }
      if (await store.update(tx, next, record.version)) return true
      record = await reread(store, record.id, definition)
      continue
    }
    if (step.undo && !undid) {
      const ctx = {
        sagaId: record.id,
        step: step.name,
        key: `${record.id}:${step.name}:undo`,
        attempt: 1,
        results: { ...record.results, [step.name]: result },
        fail(reason: string): never {
          throw new SagaStepFailed(reason)
        },
      }
      await step.undo(record.input as never, result as never, ctx as never)
      undid = true
    }
    const next = {
      ...record,
      results: { ...record.results, [step.name]: result },
      log: logged(record, { step: step.name, outcome: 'undone', error: LATE_REPLY }),
      version: record.version + 1,
      updatedAt: new Date(),
    }
    if (await store.update(tx, next, record.version)) return true
    // changed meanwhile (an undo of its own finished): record it on the saga as it is now
    record = await reread(store, record.id, definition)
  }
  return true
}

async function arrive(
  store: SagaStore,
  tx: unknown,
  definition: SagaDefinition,
  step: StepDefinition,
  wait: WaitDefinition,
  failedOn: boolean,
  payload: unknown,
  first: SagaRecord,
): Promise<boolean> {
  const reason = failedOn
    ? refusalReason(step.name, wait, payload, first.input)
    : `${step.name}: ${wait.event.name} arrived`
  let record: SagaRecord | undefined = first
  for (let attempt = 0; attempt < 10 && record; attempt++) {
    if (
      record.stepName !== step.name ||
      (record.status !== 'running' && record.status !== 'waiting')
    )
      return false
    let patch: Partial<SagaRecord>
    if (record.status === 'running') {
      // its run has not finished yet: the runner takes the event when it does
      if (record.received?.step === record.step) return false
      patch = { received: { step: record.step, failed: failedOn, reason, payload } }
    } else if (failedOn) {
      // the work was refused, so this step is not undone: only the ones before it
      const ran = [...(record.ran ?? [])]
      const own = ran.lastIndexOf(step.name)
      if (own >= 0) ran.splice(own, 1)
      patch = {
        ...compensation(definition, record, reason, ran),
        log: logged(record, { step: step.name, outcome: 'failed', error: reason }),
      }
    } else {
      patch = {
        status: 'running',
        ...at(definition, nextStep(definition, record.ran ?? [step.name])),
        attempts: 0,
        results: { ...record.results, [step.name]: payload },
        leaseOwner: null,
        wakeAt: new Date(),
        log: logged(record, { step: step.name, outcome: 'received' }),
      }
    }
    const next = { ...record, ...patch, version: record.version + 1, updatedAt: new Date() }
    if (await store.update(tx, next, record.version)) return record.status === 'waiting'
    record = await reread(store, record.id, definition)
  }
  return false
}

async function reread(
  store: SagaStore,
  id: string,
  definition: SagaDefinition,
): Promise<SagaRecord | undefined> {
  const record = await store.get(id)
  return record ? tracked(record, definition) : undefined
}
