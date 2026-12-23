import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { Elysia } from 'elysia'
import { TemenosConfigError } from '../errors/config-error'
import { actingUser, messageTenant } from '../events/broker'
import { addListener, type EventDefinition, encryptedFields } from '../events/index'
import { ENCRYPTED_HEADER, openFields } from '../events/secure'
import { Broker, type BrokerMessage } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, registryOf } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'

/** Options of `readModel()`. */
export interface ReadModelOptions {
  /**
   * Empties the read model before `tmn replay` fills it again from the broker (delete its rows).
   * Without it, replay applies the messages over what is there, so its handlers must be upserts.
   */
  reset?: () => unknown
}

/** A read model as `readModel` makes it: an Elysia plugin (add it with `.use()`) with `from`. */
export type ReadModel = Elysia & ReadModelApi

/** The methods of a read model. */
export interface ReadModelApi {
  /** The read model's name (`tmn replay <name>`). */
  readonly readModelName: string
  /**
   * Keeps the copy up to date from an event of another service (declared with a version, in the
   * contracts package). Delivery is a listener's: at least once, after the commit. Make the
   * handler an upsert, so applying a message twice, or replaying it, leaves the same row.
   */
  from<Schema extends TSchema>(
    event: EventDefinition<Schema>,
    handler: (payload: Static<Schema>) => unknown,
  ): ReadModel
}

interface Definition {
  readonly name: string
  readonly reset: (() => unknown) | undefined
  readonly handlers: Array<{ event: EventDefinition; handler: (payload: unknown) => unknown }>
}

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
const models = new WeakMap<Registry, Map<string, Definition>>()
let modelId = 0

const modelsOf = (registry: Registry) => {
  let map = models.get(registry)
  if (!map) {
    map = new Map()
    models.set(registry, map)
  }
  return map
}

/**
 * Declares a read model: a local copy of data another service owns, kept up to date by its events
 * (MICROSERVICES §6.2). It is code like any listener; marking it a read model lets
 * `tmn replay <name>` rebuild it from the messages the broker keeps (a new service, a bug fixed in
 * a handler, a column added).
 *
 * @example
 * // services/loans/src/modules/books/book-titles.read-model.ts
 * export const bookTitles = readModel('book-titles', {
 *   reset: () => db.delete(bookTitlesTable),
 * })
 *   .from(BookUpdated, async (book) => {
 *     await db.insert(bookTitlesTable).values({ id: book.bookId, title: book.title })
 *       .onConflictDoUpdate({ target: bookTitlesTable.id, set: { title: book.title } })
 *   })
 *   .from(BookRemoved, ({ bookId }) => db.delete(bookTitlesTable).where(eq(bookTitlesTable.id, bookId)))
 *
 * // app.ts: .use(bookTitles)
 */
export function readModel(name: string, options: ReadModelOptions = {}): ReadModel {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `readModel('${name}'): the name must be lower-case words joined by dots or dashes, such as 'book-titles'.`,
    )
  }
  const definition: Definition = { name, reset: options.reset, handlers: [] }
  const attached = new WeakSet<Registry>()
  const attach = (registry: Registry | undefined) => {
    if (!registry || attached.has(registry)) return
    const existing = modelsOf(registry).get(name)
    if (existing && existing !== definition) {
      throw new TemenosConfigError(
        `Two read models are named '${name}' in this app. Give each its own name.`,
      )
    }
    attached.add(registry)
    modelsOf(registry).set(name, definition)
    for (const { event, handler } of definition.handlers) {
      addListener(registry, event, handler, { name: `read-model:${name}` }, handler)
    }
  }
  const plugin = new Elysia({ name: `temenos-read-model:${name}#${++modelId}` })
    .onRequest(() => attach(currentRegistry()))
    .onStart((app) => attach(registryOf(app)))
  const api = {
    readModelName: name,
    from(event: EventDefinition, handler: (payload: unknown) => unknown) {
      const what = `readModel('${name}').from(${event?.name})`
      if (!event?.name || !event.schema) {
        throw new TemenosConfigError(`${what}: needs an event made with event().`)
      }
      if (event.version === undefined) {
        throw new TemenosConfigError(
          `${what}: a read model copies data of another service, so its events cross services and need a version (event(…, { version: 1 }) in the contracts package). Use on() for an event of this service.`,
        )
      }
      if (
        definition.handlers.some(
          (h) => h.event.name === event.name && h.event.version === event.version,
        )
      ) {
        throw new TemenosConfigError(`${what}: the read model already handles that event.`)
      }
      if (typeof handler !== 'function') throw new TemenosConfigError(`${what}: needs a handler.`)
      definition.handlers.push({ event, handler })
      return plugin
    },
  }
  return Object.assign(plugin, api) as unknown as ReadModel
}

/** The read models an app uses, by name. */
export function readModelsOf(registry: Registry): ReadonlyMap<string, Definition> {
  return modelsOf(registry)
}

/** What `tmn replay` did. */
export interface ReplayResult {
  readonly readModel: string
  readonly reset: boolean
  readonly applied: number
  readonly skipped: number
  readonly topics: readonly string[]
}

/**
 * Rebuilds a read model from the broker: empties it (`reset`, unless `keep`), then hands it every
 * message the broker keeps of its events (since `since`), oldest first, one at a time.
 */
export async function replayReadModel(
  registry: Registry,
  name: string,
  options: { since?: Date; keep?: boolean } = {},
): Promise<ReplayResult> {
  const definition = modelsOf(registry).get(name)
  if (!definition) {
    const known = [...modelsOf(registry).keys()]
    throw new TemenosConfigError(
      `This app has no read model '${name}'.${known.length ? ` It has: ${known.join(', ')}.` : ' Declare one with readModel() and add it with .use().'}`,
    )
  }
  const broker = getProvider(registry, Broker)
  if (!broker?.replay) {
    throw new TemenosConfigError(
      broker
        ? 'The broker plugin of this app cannot replay messages.'
        : 'Replay reads the messages the broker keeps, and this app has no broker plugin. Add one: tmn add nats (or broker-postgres).',
    )
  }
  // all messages of every event first, then applied in the order they happened
  const messages: Array<{
    message: BrokerMessage
    handler: (payload: unknown) => unknown
    schema: TSchema
    event: EventDefinition
  }> = []
  const topics: string[] = []
  for (const { event, handler } of definition.handlers) {
    const topic = `${event.name}.v${event.version}`
    topics.push(topic)
    await broker.replay(
      { topic, ...(options.since ? { since: options.since } : {}) },
      async (message) => {
        messages.push({ message, handler, schema: event.schema, event })
      },
    )
  }
  messages.sort((a, b) => a.message.occurredAt.localeCompare(b.message.occurredAt))
  const reset = !options.keep && definition.reset !== undefined
  if (reset) await runBound(registry, {}, async () => definition.reset?.())
  let applied = 0
  let skipped = 0
  for (const { message, handler, schema, event } of messages) {
    const payload = message.headers?.[ENCRYPTED_HEADER]
      ? openFields(encryptedFields.get(event) ?? [], message.payload)
      : message.payload
    if (!Value.Check(schema, payload)) {
      skipped++
      registry.logger.warn('replay skipped a message that does not match its event', {
        topic: message.topic,
        id: message.id,
      })
      continue
    }
    // as a live delivery: for the message's tenant and user, and not at all when they are not signed
    const tenantId = messageTenant(message)
    const acting = actingUser(message)
    if (tenantId === false || acting === false) {
      skipped++
      registry.logger.warn('replay skipped a message whose tenant or user is not signed', {
        topic: message.topic,
        id: message.id,
      })
      continue
    }
    await runBound(registry, { requestId: message.requestId, tenantId, ...acting }, async () =>
      handler(payload),
    )
    applied++
  }
  return { readModel: name, reset, applied, skipped, topics }
}
