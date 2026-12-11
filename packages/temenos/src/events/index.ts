import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { Elysia } from 'elysia'
import { getContext, type PendingEvent } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { currentRegistry, type Registry, registryOf } from '../plugins/registry'
import { dispatchNow, eventsOf, type Listener, startRelay } from './engine'

export { settleEvents, stopEvents } from './engine'

/** An event: a name and the shape of its data. Make one with `event()`. */
export interface EventDefinition<Schema extends TSchema = TSchema> {
  readonly name: string
  readonly schema: Schema
}

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/

/**
 * Declares an event. Put it in the module's `*.schema.ts`, next to the data it describes.
 * Event data is JSON: use ISO strings for dates, not `Date` objects.
 *
 * @example
 * import { event, t } from 'temenos'
 *
 * export const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))
 */
export function event<const Schema extends TSchema>(
  name: string,
  schema: Schema,
): EventDefinition<Schema> {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `event('${name}'): the name must be lower-case words joined by dots or dashes, such as 'loan.created' or 'fine.paid'.`,
    )
  }
  return Object.freeze({ name, schema })
}

const messageOf = (schema: TSchema, value: unknown): string =>
  [...Value.Errors(schema, value)]
    .slice(0, 3)
    .map((e) => `${e.path.replace(/^\//, '').replaceAll('/', '.') || 'payload'}: ${e.message}`)
    .join('; ')

/**
 * Announces that something happened. Listeners (`on`) run afterwards, never inside the caller:
 * inside `transaction()` the event is stored with the business data and delivered after the
 * transaction commits, and dropped if it rolls back. Outside a transaction it is delivered at once.
 * `emit` returns immediately; a failing listener never affects the caller.
 *
 * @example
 * import { emit, transaction } from 'temenos'
 *
 * await transaction(async () => {
 *   const [loan] = await db.insert(loans).values(input).returning()
 *   emit(LoanCreated, { loanId: String(loan.id) })
 * })
 */
export function emit<const Schema extends TSchema>(
  definition: EventDefinition<Schema>,
  payload: Static<Schema>,
): void {
  const context = getContext()
  const registry = currentRegistry()
  if (!context || !registry) {
    throw new TemenosConfigError(
      `emit(${definition.name}) was called outside a request or job run of an app, so it cannot tell which listeners to use. Call it from a route handler, a service called by one, or a job.`,
    )
  }
  // the listener sees what a stored event would give it: plain JSON
  const data: unknown = JSON.parse(JSON.stringify(payload ?? null))
  if (!Value.Check(definition.schema, data)) {
    throw new TemenosConfigError(
      `emit(${definition.name}): the data does not match the event's schema (${messageOf(definition.schema, data)}). Event data is JSON, so dates must be ISO strings.`,
    )
  }
  const state = eventsOf(registry)
  if (!state.listeners.get(definition.name)?.length) {
    registry.logger.debug('event has no listener', { event: definition.name })
    return
  }
  const entry: PendingEvent = {
    id: crypto.randomUUID(),
    name: definition.name,
    payload: data,
    requestId: context.requestId,
    userId: context.user?.id ?? null,
  }
  if (context.outbox) context.outbox.push(entry)
  else dispatchNow(registry, entry)
}

/** Options of `on`. */
export interface ListenerOptions {
  /**
   * A stable name for this listener. Needed only when the handler is an anonymous function: after a
   * failure the event is retried only for listeners that did not finish, matched by this name.
   */
  name?: string
}

let listenerId = 0

function register(
  registry: Registry,
  definition: EventDefinition,
  handler: Listener['handler'],
  options: ListenerOptions,
  token: object,
): void {
  const state = eventsOf(registry)
  const list = state.listeners.get(definition.name) ?? []
  if (list.some((l) => (l as Listener & { token?: object }).token === token)) return
  const given = options.name ?? (handler.name || undefined)
  const key = given ?? `${definition.name}#${list.length + 1}`
  if (list.some((l) => l.key === key)) {
    throw new TemenosConfigError(
      `Two listeners of '${definition.name}' are both named '${key}'. Give each a different name: on(${definition.name}, handler, { name: '...' }).`,
    )
  }
  list.push(Object.assign({ key, handler }, { token }) as Listener)
  state.listeners.set(definition.name, list)
  startRelay(registry)
}

/**
 * Runs `handler` whenever the event is emitted (after the emitting transaction commits). Returns an
 * Elysia plugin: add it with `.use()` in the module's service file or in `app.ts`.
 *
 * Delivery is **at least once**: a listener can run again after a crash or a failure elsewhere, so
 * make it safe to repeat. A listener that throws is retried with a growing delay, and never
 * affects the request that emitted the event. Name the handler (`async function notifyMember`) so a
 * retry skips listeners that already finished.
 *
 * @example
 * import { on } from 'temenos'
 *
 * export const loanListeners = on(LoanCreated, async function notifyMember({ loanId }) {
 *   await mail.send(...)
 * })
 */
export function on<const Schema extends TSchema>(
  definition: EventDefinition<Schema>,
  handler: (payload: Static<Schema>) => unknown,
  options: ListenerOptions = {},
) {
  const token = {}
  const start = (registry: Registry | undefined) => {
    if (registry) register(registry, definition, handler as Listener['handler'], options, token)
  }
  // registered when the app starts, or by the first request of an app served through `handle`
  return new Elysia({ name: `temenos-listener:${definition.name}#${++listenerId}` })
    .onRequest(() => start(currentRegistry()))
    .onStart((app) => start(registryOf(app)))
}
