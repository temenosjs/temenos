import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { Elysia } from 'elysia'
import { getContext, onCommit } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import type { EventDefinition } from '../events/index'
import type { SagaRecord } from '../plugins/contracts'
import { currentRegistry, type Registry, registryOf } from '../plugins/registry'
import {
  attachSaga,
  kick,
  openTransaction,
  type SagaDefinition,
  type StepDefinition,
  sagaStateOf,
  storeOf,
  type WaitDefinition,
} from './runner'

export { memorySagaStore } from './memory'

/** What a step's `run` and `undo` get besides the saga's input. */
export interface SagaStepContext<Results = Record<string, unknown>> {
  /** The saga run's id (what `start` returned). */
  readonly sagaId: string
  /** The step's name. */
  readonly step: string
  /**
   * The same on every try of this step of this saga run (`<sagaId>:<step>`, `…:undo` for the
   * undo): pass it as the idempotency key of anything the step does outside this service.
   */
  readonly key: string
  /** Which try this is, from 1. */
  readonly attempt: number
  /** What the steps before this one returned (a step that waits: the event's data), by name. */
  readonly results: Results
  /** Fails the step for good: no more tries, the saga undoes the steps before it. */
  fail(reason: string): never
}

/**
 * An event a step waits for, and which ones are this saga's. Without `match`, the event must be
 * emitted by work the step started (a command it sent, a call it made): it carries the step's
 * request id. With `match`, any such event whose data `match` accepts.
 */
export interface SagaWait<Input, Schema extends TSchema> {
  /** The event. */
  readonly event: EventDefinition<Schema>
  /** Whether this event (its data) belongs to the saga run started with `input`. */
  readonly match?: (payload: Static<Schema>, input: Input) => boolean
  /**
   * `failOn` only: why the step failed, made from the event's data (such as how many were left).
   * Without it, the event's `reason` or `message` field is used when it has one, else its data.
   * The saga's error (and `onUndone`'s reason) is `<step>: <event>: <reason>`.
   */
  readonly reason?: (payload: Static<Schema>, input: Input) => string
}

/** A step that does its work in `run`. */
export interface SagaStepOptions<Input, Results, Result> {
  /** Does the step's work and returns its result (kept as JSON). Runs in a transaction with the saga's progress. */
  run(input: Input, ctx: SagaStepContext<Results>): Result
  /** Undoes the step when a later step fails or the saga times out; gets what `run` returned. */
  undo?(input: Input, result: Awaited<Result>, ctx: SagaStepContext<Results>): unknown
  /** Tries after the first before the saga undoes (default 3, with a growing delay). */
  retries?: number
}

/** A step that starts work elsewhere in `run` (usually `send` of a command) and waits for its event. */
export interface SagaWaitStepOptions<
  Input,
  Results,
  Schema extends TSchema,
  FailSchema extends TSchema = TSchema,
> {
  /** Starts the work. Its return value is not kept: the step's result is the event's data. */
  run(input: Input, ctx: SagaStepContext<Results>): unknown
  /** The event that finishes the step; its data is the step's result. */
  waitFor: EventDefinition<Schema> | SagaWait<Input, Schema>
  /** An event that fails the step (the work was refused): the saga undoes the steps before it. */
  failOn?: EventDefinition<FailSchema> | SagaWait<Input, FailSchema>
  /** Undoes the step (also when the saga times out while waiting); gets the event's data, if it came. */
  undo?(input: Input, result: Static<Schema> | undefined, ctx: SagaStepContext<Results>): unknown
  /** Tries of `run` after the first (default 3). */
  retries?: number
}

/** Options of `defineSaga()`. */
export interface SagaOptions<Schema extends TSchema> {
  /** The shape of the data a saga run starts with (JSON). */
  input: Schema
  /** Undo the saga if it has not finished this long after it started (`'2m'`, `'1h'`, ms). */
  timeout?: Duration
}

/** A saga: steps that run in order, undone in reverse when one fails. Add it to the app with `.use()`. */
export interface SagaApi<Input, Results> {
  /** The saga's name. */
  readonly sagaName: string
  /**
   * Adds a step that waits for an event after its `run`: the saga stays `waiting` until the event
   * arrives (or `failOn` arrives, or the saga times out).
   */
  step<const Name extends string, Schema extends TSchema, FailSchema extends TSchema = TSchema>(
    name: Name,
    step: SagaWaitStepOptions<Input, Results, Schema, FailSchema>,
  ): Saga<Input, Results & { [K in Name]: Static<Schema> }>
  /** Adds a step. Its result is what `run` returns, and later steps see it in `ctx.results`. */
  step<const Name extends string, Result>(
    name: Name,
    step: SagaStepOptions<Input, Results, Result>,
  ): Saga<Input, Results & { [K in Name]: Awaited<Result> }>
  /**
   * Runs once when every step has finished, in a transaction with the saga's `done` (mark the order
   * confirmed here). Throwing tries it again later, like a step.
   */
  onDone(
    handler: (input: Input, results: Results, ctx: { readonly sagaId: string }) => unknown,
  ): Saga<Input, Results>
  /**
   * Runs once when the saga has been undone (a step failed, a `failOn` event arrived or it timed
   * out), with the reason, in a transaction with its `compensated` (mark the order cancelled here).
   * Throwing tries it again later. Not run when an undo itself gave up (the saga is `failed`).
   */
  onUndone(
    handler: (input: Input, reason: string, ctx: { readonly sagaId: string }) => unknown,
  ): Saga<Input, Results>
  /**
   * Starts a saga run and resolves its id; the steps run in the background. Inside
   * `transaction()` the run is stored with your data and starts after the commit. Starting twice
   * with the same `id` starts it once.
   */
  start(input: Input, options?: { id?: string }): Promise<string>
  /** A saga run's stored state, or `undefined`. */
  status(id: string): Promise<SagaRecord | undefined>
}

/** A saga as `defineSaga` makes it: an Elysia plugin (add it with `.use()`) with the saga's methods. */
export type Saga<Input, Results = Record<never, never>> = Elysia & SagaApi<Input, Results>

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
const ID = /^[A-Za-z0-9._-]{1,100}$/

let sagaId = 0

/** Each saga's definition, for the test helpers (`runSaga`). */
export const sagaDefinitions = new WeakMap<object, SagaDefinition>()

const waitOf = (
  what: string,
  wait: EventDefinition | SagaWait<unknown, TSchema> | undefined,
): WaitDefinition | undefined => {
  if (wait === undefined) return undefined
  const definition = 'event' in wait ? wait : { event: wait }
  if (!definition.event?.name || !definition.event.schema) {
    throw new TemenosConfigError(
      `${what} must be an event (event() or command()), or { event, match }.`,
    )
  }
  return definition as WaitDefinition
}

/**
 * Declares a saga: a workflow across services whose steps run in order, each retried, and whose
 * finished steps are undone in reverse order when a later one fails or the saga times out. Its
 * state is stored (a saga table, `sagaTable()` from `@temenosjs/drizzle`), so it carries on after
 * a crash or a restart, on any instance. Add it to the app with `.use()`, then `start` it.
 *
 * Each step runs in a transaction together with the saga's progress, so its own writes happen
 * once. Work outside the service can run again after a crash: pass `ctx.key` as its
 * idempotency key.
 *
 * @example
 * import { defineSaga, send, t } from 'temenos'
 *
 * export const BorrowSaga = defineSaga('borrow-book', {
 *   input: t.Object({ memberId: t.String(), bookId: t.String() }),
 *   timeout: '2m',
 * })
 *   .step('check-member', { run: ({ memberId }) => memberService.assertInGoodStanding(memberId) })
 *   .step('reserve-copy', {
 *     run: ({ bookId }) => send(ReserveCopy, { bookId }),
 *     waitFor: CopyReserved,
 *     failOn: CopyUnavailable,
 *     undo: (_input, copy) => copy && send(ReleaseCopy, { copyId: copy.copyId }),
 *   })
 *   .step('open-loan', {
 *     run: ({ memberId }, ctx) =>
 *       loanService.open({ memberId, copyId: ctx.results['reserve-copy'].copyId }),
 *     undo: (_input, loan) => loanService.cancel(loan.id),
 *   })
 *
 * // app.ts: .use(BorrowSaga); in a route or service:
 * const id = await BorrowSaga.start({ memberId, bookId })
 */
export function defineSaga<const Schema extends TSchema>(
  name: string,
  options: SagaOptions<Schema>,
): Saga<Static<Schema>> {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `defineSaga('${name}'): the name must be lower-case words joined by dots or dashes, such as 'borrow-book'.`,
    )
  }
  if (!options?.input || typeof options.input !== 'object') {
    throw new TemenosConfigError(
      `defineSaga('${name}'): input must be the schema of the saga's data, such as t.Object({ memberId: t.String() }).`,
    )
  }
  const definition: SagaDefinition = {
    name,
    input: options.input,
    timeoutMs:
      options.timeout === undefined
        ? undefined
        : toMilliseconds(options.timeout, `defineSaga('${name}') timeout`),
    steps: [],
  }
  let started = false
  const attach = (registry: Registry | undefined) => {
    if (!registry) return
    if (definition.steps.length === 0) {
      throw new TemenosConfigError(
        `Saga '${name}' has no steps. Add them with .step('name', { run }).`,
      )
    }
    started = true
    attachSaga(registry, definition)
  }
  const plugin = new Elysia({ name: `temenos-saga:${name}#${++sagaId}` })
    .onRequest(() => attach(currentRegistry()))
    .onStart((app) => attach(registryOf(app)))

  const end = (hook: 'onDone' | 'onUndone', handler: unknown) => {
    const what = `defineSaga('${name}').${hook}()`
    if (started)
      throw new TemenosConfigError(
        `${what}: the saga is already running in an app. Set it where the saga is defined.`,
      )
    if (typeof handler !== 'function') throw new TemenosConfigError(`${what} needs a function.`)
    if (definition[hook])
      throw new TemenosConfigError(`${what}: the saga already has one; put all of it in one.`)
    definition[hook] = handler as never
    return plugin
  }
  const api = {
    sagaName: name,
    step(stepName: string, step: Record<string, unknown>) {
      const what = `defineSaga('${name}').step('${stepName}')`
      if (started) {
        throw new TemenosConfigError(
          `${what}: the saga is already running in an app. Add every step where the saga is defined.`,
        )
      }
      if (!NAME.test(stepName)) {
        throw new TemenosConfigError(
          `${what}: the step name must be lower-case words joined by dots or dashes, such as 'reserve-copy'.`,
        )
      }
      if (definition.steps.some((s) => s.name === stepName)) {
        throw new TemenosConfigError(`${what}: the saga already has a step with that name.`)
      }
      if (typeof step?.run !== 'function') {
        throw new TemenosConfigError(`${what}: needs run, the function that does the step's work.`)
      }
      if (step.undo !== undefined && typeof step.undo !== 'function') {
        throw new TemenosConfigError(`${what}: undo must be a function.`)
      }
      const retries = step.retries ?? 3
      if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0) {
        throw new TemenosConfigError(`${what}: retries must be a whole number from 0.`)
      }
      const waitFor = waitOf(`${what} waitFor`, step.waitFor as never)
      const failOn = waitOf(`${what} failOn`, step.failOn as never)
      if (failOn && !waitFor) {
        throw new TemenosConfigError(
          `${what}: failOn needs waitFor (a step that does not wait has nothing to fail on). Throw from run, or call ctx.fail(reason).`,
        )
      }
      definition.steps.push({
        name: stepName,
        run: step.run as StepDefinition['run'],
        ...(step.undo ? { undo: step.undo as NonNullable<StepDefinition['undo']> } : {}),
        ...(waitFor ? { waitFor } : {}),
        ...(failOn ? { failOn } : {}),
        retries,
      })
      return plugin
    },
    onDone(handler: unknown) {
      return end('onDone', handler)
    },
    onUndone(handler: unknown) {
      return end('onUndone', handler)
    },
    async start(input: unknown, startOptions: { id?: string } = {}): Promise<string> {
      const registry = currentRegistry()
      const context = getContext()
      if (!registry || !context) {
        throw new TemenosConfigError(
          `${name}.start() was called outside a request or job run of an app. Call it from a route handler, a service called by one, or a job.`,
        )
      }
      if (sagaStateOf(registry).definitions.get(name) !== definition) {
        throw new TemenosConfigError(
          `Saga '${name}' is not part of this app. Add it in app.ts (or the module's service file): .use(${pascal(name)}Saga).`,
        )
      }
      const data: unknown = JSON.parse(JSON.stringify(input ?? null))
      if (!Value.Check(definition.input, data)) {
        const why = [...Value.Errors(definition.input, data)]
          .slice(0, 3)
          .map((e) => `${e.path.replace(/^\//, '').replaceAll('/', '.') || 'input'}: ${e.message}`)
          .join('; ')
        throw new TemenosConfigError(
          `${name}.start(): the input does not match the saga's input schema (${why}).`,
        )
      }
      const id = startOptions.id ?? crypto.randomUUID()
      if (!ID.test(id)) {
        throw new TemenosConfigError(
          `${name}.start(): the id must be 1-100 letters, digits, dots, dashes or underscores, got '${id}'.`,
        )
      }
      const now = new Date()
      const record: SagaRecord = {
        id,
        name,
        status: 'running',
        step: 0,
        stepName: (definition.steps[0] as StepDefinition).name,
        ran: [],
        input: data,
        results: {},
        attempts: 0,
        error: null,
        deadline:
          definition.timeoutMs === undefined
            ? null
            : new Date(now.getTime() + definition.timeoutMs),
        wakeAt: now,
        leaseOwner: null,
        version: 1,
        requestId: context.requestId,
        actor: context.user?.id ?? null,
        tenantId: context.tenantId,
        received: null,
        log: [],
        createdAt: now,
        updatedAt: now,
      }
      const { store, durable } = storeOf(registry)
      const inserted = await store.insert(durable ? openTransaction(registry) : undefined, record)
      if (!inserted) return id // started before: once per id
      if (!onCommit(() => void kick(registry, id))) void kick(registry, id)
      return id
    },
    async status(id: string): Promise<SagaRecord | undefined> {
      const registry = currentRegistry()
      if (!registry) {
        throw new TemenosConfigError(
          `${name}.status() was called outside a request or job run of an app.`,
        )
      }
      const record = await storeOf(registry).store.get(id)
      return record?.name === name ? record : undefined
    },
  }
  const saga = Object.assign(plugin, api)
  sagaDefinitions.set(saga, definition)
  return saga as unknown as Saga<Static<Schema>>
}

const pascal = (name: string) =>
  name
    .split(/[.-]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')
