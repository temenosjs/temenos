import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { Elysia } from 'elysia'
import { getAppConfig } from '../app/config'
import { getContext, type PendingEvent } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { currentRegistry, type Registry, registryOf } from '../plugins/registry'
import { brokerEntry, brokerOf, listenerKeyOf, noteListened } from './broker'
import { dispatchNow, eventsOf, type Listener, startRelay } from './engine'
import { encryptedPaths, flaggedNames, messageFlagged } from './secure'

/** The `encrypt: true` fields of each versioned event or command (ADR-116). */
export const encryptedFields = new WeakMap<EventDefinition, string[][]>()

export { settleEvents, stopEvents } from './engine'

/** An event: a name and the shape of its data. Make one with `event()`. */
export interface EventDefinition<Schema extends TSchema = TSchema> {
  readonly name: string
  readonly schema: Schema
  /**
   * Set for an event other services subscribe to (declared in the system's contracts package).
   * With a broker plugin installed, it travels over the broker; without one it stays in-process.
   */
  readonly version?: number
  /**
   * The payload field whose value orders this event's messages (`event(…, { ordered })`): a service
   * handles the messages of one value one at a time, in the order they were published.
   */
  readonly orderKey?: string
  /**
   * An earlier version of the same event that `emit` publishes too, from this version's data
   * (`event(…, { alsoAs })`): consumers of the old version keep receiving it while they move.
   */
  readonly alsoAs?: {
    readonly event: EventDefinition
    readonly map: (payload: never) => unknown
  }
}

/**
 * An earlier version to keep publishing during a migration: `emit` of the new version also emits
 * `event` with the data `map` makes from it.
 */
export interface AlsoAs<Payload, Old extends TSchema = TSchema> {
  /** The earlier version, as declared in the contracts package. */
  readonly event: EventDefinition<Old>
  /** Makes the earlier version's data from the new version's data. */
  readonly map: (payload: Payload) => Static<Old>
}

/** Options of `event()`. */
export interface EventOptions<Payload = unknown, Old extends TSchema = TSchema> {
  /**
   * Makes this an event that crosses services, at this version (a whole number from 1). In an app
   * with a broker plugin, `emit` publishes it to the topic `<name>.v<version>` and `on` subscribes
   * this service to that topic, with retries, a dead-letter queue and de-duplication. Without a
   * broker it is delivered in-process like any event. Declare such events once, in the system's
   * contracts package.
   */
  version?: number
  /**
   * Keeps the messages of one key in order (needs `version`). Each service handles the messages
   * that share the key one at a time, in the order they were published; a message being retried
   * holds back the later ones of its key, not the others. `true` uses the first field named `id`
   * or ending in `Id` (`loanId`); a string names the field. Costs throughput, so use it only when
   * a consumer needs the order (a status that moves `opened → returned`).
   */
  ordered?: boolean | string
  /**
   * Publish an earlier version too, while its consumers move to this one (a breaking change,
   * MICROSERVICES §12): `alsoAs: { event: LoanOpenedV1, map: (v2) => ({ ... }) }`. Every `emit` of
   * this version then also emits the earlier one, with the data `map` returns. Both must have the
   * same name; the earlier one a lower version. Remove it once no service listens to the old version.
   */
  alsoAs?: AlsoAs<Payload, Old>
}

/** The field that orders an event's messages: the one named, or the first `id`/`…Id` field. */
function orderKeyOf(name: string, schema: TSchema, ordered: boolean | string): string {
  const properties = (schema as { properties?: Record<string, TSchema> }).properties ?? {}
  const fields = Object.keys(properties)
  const field =
    typeof ordered === 'string' ? ordered : fields.find((f) => f === 'id' || /[a-z0-9]Id$/.test(f))
  if (!field) {
    throw new TemenosConfigError(
      `event('${name}'): ordered: true orders by the first field named 'id' or ending in 'Id', and the schema has none. Name the field: { ordered: 'memberId' }.`,
    )
  }
  const type = (properties[field] as { type?: unknown } | undefined)?.type
  if (type !== 'string' && type !== 'integer' && type !== 'number') {
    throw new TemenosConfigError(
      `event('${name}'): ordered by '${field}', which must be a string or number field of the schema${properties[field] ? '' : ' (it has no such field)'}.`,
    )
  }
  return field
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
 *
 * // packages/contracts: an event other services subscribe to (over the broker)
 * export const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 1 })
 *
 * // each service handles the messages of one loan in order
 * export const LoanStatusChanged = event(
 *   'loans.loan-status-changed',
 *   t.Object({ loanId: t.String(), status: t.String() }),
 *   { version: 1, ordered: true },
 * )
 */
export function event<const Schema extends TSchema, Old extends TSchema = TSchema>(
  name: string,
  schema: Schema,
  options: EventOptions<Static<Schema>, Old> = {},
): EventDefinition<Schema> {
  return define('event', name, schema, options)
}

/** Checks and freezes an event's or a command's definition. */
export function define<const Schema extends TSchema>(
  kind: 'event' | 'command',
  name: string,
  schema: Schema,
  options: EventOptions<never, TSchema>,
  extra: Record<string, unknown> = {},
): EventDefinition<Schema> {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `${kind}('${name}'): the name must be lower-case words joined by dots or dashes, such as 'loan.created' or 'fine.paid'.`,
    )
  }
  const { version, ordered, alsoAs } = options
  if (version === undefined) {
    if (ordered !== undefined && ordered !== false) {
      throw new TemenosConfigError(
        `event('${name}'): ordered needs a version. Order is kept between services, over the broker: event('${name}', schema, { version: 1, ordered: true }).`,
      )
    }
    if (alsoAs) {
      throw new TemenosConfigError(
        `event('${name}'): alsoAs needs a version: it publishes an earlier version of an event between services.`,
      )
    }
    return Object.freeze({ name, schema, ...extra })
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new TemenosConfigError(
      `${kind}('${name}'): version must be a whole number from 1, got ${String(version)}.`,
    )
  }
  if (alsoAs) {
    const old = alsoAs.event
    if (old?.name !== name || old.version === undefined || old.version >= version) {
      throw new TemenosConfigError(
        `${kind}('${name}') v${version}: alsoAs must be an earlier version of the same ${kind} (${name} with a version below ${version}), got ${old?.name ?? 'nothing'}${old?.version === undefined ? '' : ` v${old.version}`}.`,
      )
    }
    if (typeof alsoAs.map !== 'function') {
      throw new TemenosConfigError(
        `${kind}('${name}') v${version}: alsoAs needs map, a function that makes v${old.version}'s data from v${version}'s.`,
      )
    }
  }
  // logs redact the fields a message marks pii, secret or encrypt
  for (const key of flaggedNames(schema)) messageFlagged.add(key)
  const encrypted = encryptedPaths(name, schema)
  const definition = Object.freeze({
    name,
    schema,
    version,
    ...(ordered === undefined || ordered === false
      ? {}
      : { orderKey: orderKeyOf(name, schema, ordered) }),
    ...(alsoAs ? { alsoAs: Object.freeze({ event: alsoAs.event, map: alsoAs.map }) } : {}),
    ...extra,
  })
  if (encrypted.length > 0) encryptedFields.set(definition, encrypted)
  return definition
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
  raise('emit', definition, payload)
}

/** `emit` and `send`: checks the data (and an earlier version's), then queues it. */
export function raise(verb: 'emit' | 'send', definition: EventDefinition, payload: unknown): void {
  const context = getContext()
  const registry = currentRegistry()
  if (!context || !registry) {
    throw new TemenosConfigError(
      `${verb}(${definition.name}) was called outside a request or job run of an app, so it cannot tell which listeners to use. Call it from a route handler, a service called by one, or a job.`,
    )
  }
  // the listener sees what a stored event would give it: plain JSON
  const data: unknown = JSON.parse(JSON.stringify(payload ?? null))
  if (!Value.Check(definition.schema, data)) {
    throw new TemenosConfigError(
      `${verb}(${definition.name}): the data does not match the event's schema (${messageOf(definition.schema, data)}). Event data is JSON, so dates must be ISO strings.`,
    )
  }
  const also = definition.alsoAs
  let older: unknown
  if (also) {
    // the earlier version, from the same data (MICROSERVICES §12): checked before anything is sent
    older = JSON.parse(JSON.stringify((also.map as (p: unknown) => unknown)(data) ?? null))
    if (!Value.Check(also.event.schema, older)) {
      throw new TemenosConfigError(
        `${verb}(${definition.name}): alsoAs.map made data that does not match v${also.event.version} (${messageOf(also.event.schema, older)}).`,
      )
    }
  }
  emitChecked(registry, context, definition, data)
  if (also) emitChecked(registry, context, also.event, older)
}

/** Queues an event whose data has been checked: to the broker, or to this app's listeners. */
export function emitChecked(
  registry: Registry,
  context: NonNullable<ReturnType<typeof getContext>>,
  definition: EventDefinition,
  data: unknown,
): void {
  // an event other services subscribe to goes to the broker, through the outbox (ADR-108)
  if (definition.version !== undefined && brokerOf(registry)) {
    const entry = brokerEntry(registry, definition, data, context)
    if (context.outbox) context.outbox.push(entry)
    else dispatchNow(registry, entry)
    return
  }
  const state = eventsOf(registry)
  const name = listenerKeyOf(definition)
  if (!state.listeners.get(name)?.length) {
    if ((definition as { kind?: string }).kind === 'command') {
      registry.logger.warn('command has no handler in this app, and no broker carries it', {
        command: name,
      })
    } else registry.logger.debug('event has no listener', { event: name })
    return
  }
  const entry: PendingEvent = {
    id: crypto.randomUUID(),
    name,
    payload: data,
    requestId: context.requestId,
    userId: context.user?.id ?? null,
    // listeners run in the tenant the event was emitted in, as a broker consumer does (ADR-121, ADR-129)
    tenantId: context.tenantId ?? null,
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

/** Adds a listener from inside temenos (a saga's wait), once per `token`. */
export function addListener(
  registry: Registry,
  definition: EventDefinition,
  handler: (payload: unknown) => unknown,
  options: ListenerOptions,
  token: object,
): void {
  register(registry, definition, handler as Listener['handler'], options, token)
}

function register(
  registry: Registry,
  definition: EventDefinition,
  handler: Listener['handler'],
  options: ListenerOptions & { single?: boolean },
  token: object,
): void {
  const state = eventsOf(registry)
  const name = listenerKeyOf(definition)
  const list = state.listeners.get(name) ?? []
  if (list.some((l) => (l as Listener & { token?: object }).token === token)) return
  const command = definition as { kind?: string; owner?: string }
  const service = getAppConfig(registry.app).service.name
  if (command.kind === 'command' && service && command.owner !== service) {
    throw new TemenosConfigError(
      `handle(${definition.name}) is in the '${service}' service, but the command belongs to '${command.owner}' (command(…, { owner })). Handle it in ${command.owner}, or change its owner in the contracts package.`,
    )
  }
  if (options.single && list.length > 0) {
    throw new TemenosConfigError(
      `Command '${name}' has two handle() calls in this app. A command has exactly one handler: keep one.`,
    )
  }
  const given = options.name ?? (handler.name || undefined)
  const key = given ?? `${definition.name}#${list.length + 1}`
  if (list.some((l) => l.key === key)) {
    throw new TemenosConfigError(
      `Two listeners of '${name}' are both named '${key}'. Give each a different name: on(${definition.name}, handler, { name: '...' }).`,
    )
  }
  list.push(Object.assign({ key, handler }, { token }) as Listener)
  state.listeners.set(name, list)
  startRelay(registry)
  if (definition.version !== undefined) noteListened(registry, definition)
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
  return listen(definition, handler, options)
}

/** The Elysia plugin behind `on` and `handle`. */
export function listen<const Schema extends TSchema>(
  definition: EventDefinition<Schema>,
  handler: (payload: Static<Schema>) => unknown,
  options: ListenerOptions & { single?: boolean },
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

export {
  type CommandDefinition,
  type CommandOptions,
  command,
  handle,
  send,
} from './commands'
