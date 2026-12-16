import { Value } from '@sinclair/typebox/value'
import { getAppConfig } from '../app/config'
import type { PendingEvent, RequestContext } from '../context'
import { activeTransaction, rawClient } from '../database/database'
import { transaction } from '../database/transaction'
import { TemenosConfigError } from '../errors/config-error'
import { sanitizeError } from '../logger/redact'
import {
  Broker,
  type BrokerDelivery,
  type BrokerMessage,
  type BrokerOutcome,
  type BrokerProvider,
  type BrokerSubscription,
  Database,
  ErrorTracker,
} from '../plugins/contracts'
import { getProvider, type Registry, warnOnce } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import { injectTrace, traced } from '../tracing'
import { eventsOf, type Listener, startRelay } from './engine'
import type { EventDefinition } from './index'

/** Delivery settings of events that cross services (ADR-108). The numbers are the owner's (§19). */
export const BROKER = {
  /** Deliveries of a message to a group before it goes to the dead-letter queue. */
  attempts: 5,
  /** First redelivery after this long, doubling each time up to the cap. */
  backoffBaseMs: 1_000,
  backoffCapMs: 60_000,
  /** Messages a subscription handles at once. */
  prefetch: 10,
  /** How long the inbox remembers a handled message (the Postgres broker keeps 7 days too). */
  inboxRetentionMs: 7 * 24 * 60 * 60 * 1000,
  /** How often the inbox is pruned. */
  pruneIntervalMs: 60 * 60 * 1000,
  /** Messages remembered by the in-memory inbox (no inbox table). */
  memoryInboxSize: 100_000,
  /** A subscription that failed (broker down at start) is tried again after this long. */
  resubscribeMs: 5_000,
} as const

/** The outbox name of a message waiting to be published (its payload is the whole envelope). */
export const PUBLISH_EVENT = 'temenos.publish'

/** Wait before redelivery `attempt + 1`, after `attempt` deliveries failed. */
export function brokerBackoffMs(attempt: number): number {
  return Math.min(BROKER.backoffBaseMs * 2 ** Math.max(0, attempt - 1), BROKER.backoffCapMs)
}

/** The topic of a versioned event: `loans.loan-created.v1`. */
export const topicOf = (definition: Pick<EventDefinition, 'name' | 'version'>): string =>
  `${definition.name}.v${definition.version}`

interface BrokerState {
  /** Versioned events this app listens to, by name. */
  readonly definitions: Map<string, EventDefinition>
  /** Open subscriptions by topic, with the provider they were made on. */
  readonly subscriptions: Map<
    string,
    { provider: BrokerProvider; subscription?: BrokerSubscription }
  >
  /** Message keys the in-memory inbox has seen, oldest first. */
  readonly memoryInbox: Set<string>
  pruneTimer: ReturnType<typeof setInterval> | undefined
  retryTimer: ReturnType<typeof setTimeout> | undefined
  publisher: boolean
  stopHooked: boolean
  /** `/metrics` counters: published by topic, handled by topic and outcome. */
  readonly published: Map<string, number>
  readonly handled: Map<string, number>
}

const states = new WeakMap<Registry, BrokerState>()

function brokerStateOf(registry: Registry): BrokerState {
  let state = states.get(registry)
  if (!state) {
    state = {
      definitions: new Map(),
      subscriptions: new Map(),
      memoryInbox: new Set(),
      pruneTimer: undefined,
      retryTimer: undefined,
      publisher: false,
      stopHooked: false,
      published: new Map(),
      handled: new Map(),
    }
    states.set(registry, state)
  }
  return state
}

/** True in the CLI's worker, which loads the app to look at it and must not consume messages. */
const inspecting = () =>
  (globalThis as Record<symbol, unknown>)[Symbol.for('temenos.inspecting')] === true

export const brokerOf = (registry: Registry): BrokerProvider | undefined =>
  getProvider(registry, Broker)

function serviceNameOf(registry: Registry, what: string): string {
  const name = getAppConfig(registry.app).service.name
  if (!name) {
    throw new TemenosConfigError(
      `${what} needs this app's service name, which names its consumer group and the source of its messages. Set createApp({ service: { name: 'loans' } }) or SERVICE_NAME.`,
    )
  }
  return name
}

/** Registers the outbox listener that hands waiting messages to the broker (once per app). */
function ensurePublisher(registry: Registry): void {
  const state = brokerStateOf(registry)
  if (state.publisher) return
  state.publisher = true
  const listener: Listener = {
    key: 'broker',
    persistent: true,
    handler: (async (message: BrokerMessage) => {
      const provider = brokerOf(registry)
      if (!provider) throw new Error('no Broker provider is installed to publish to')
      await provider.publish(message)
      count(state.published, message.topic)
    }) as Listener['handler'],
  }
  const events = eventsOf(registry)
  events.listeners.set(PUBLISH_EVENT, [listener])
  startRelay(registry)
}

/**
 * Makes the outbox entry of a versioned event: the envelope, with the trace of the current work,
 * stored and relayed like any event (written with the transaction, retried until the broker has it).
 */
export function brokerEntry(
  registry: Registry,
  definition: EventDefinition,
  payload: unknown,
  context: RequestContext,
): PendingEvent {
  ensurePublisher(registry)
  const headers = new Headers()
  injectTrace(headers)
  const message: BrokerMessage = {
    id: crypto.randomUUID(),
    topic: topicOf(definition),
    type: definition.name,
    version: definition.version as number,
    occurredAt: new Date().toISOString(),
    source: serviceNameOf(registry, `emit(${definition.name})`),
    requestId: context.requestId,
    actor: context.user?.id ?? null,
    headers: Object.fromEntries(headers),
    payload,
  }
  return {
    id: message.id,
    name: PUBLISH_EVENT,
    payload: message,
    requestId: message.requestId,
    userId: message.actor,
  }
}

/** Remembers a versioned event that has a listener, so `bindSubscriptions` subscribes to it. */
export function noteListened(registry: Registry, definition: EventDefinition): void {
  brokerStateOf(registry).definitions.set(definition.name, definition)
  const events = eventsOf(registry)
  const work = (async () => {
    // the broker plugin starts first when it was added first; wait for plugins already starting
    await registry.startQueue.catch(() => undefined)
    await bindSubscriptions(registry)
  })()
  events.inflight.add(work)
  void work.finally(() => events.inflight.delete(work))
}

/** Subscribes this service to the topic of every versioned event it listens to (once per provider). */
export async function bindSubscriptions(registry: Registry): Promise<void> {
  const provider = brokerOf(registry)
  const events = eventsOf(registry)
  if (!provider || events.stopped || inspecting()) return
  const state = brokerStateOf(registry)
  hookStop(registry, state)
  ensurePublisher(registry)
  let failed = false
  for (const definition of state.definitions.values()) {
    const topic = topicOf(definition)
    if (state.subscriptions.get(topic)?.provider === provider) continue
    const slot: { provider: BrokerProvider; subscription?: BrokerSubscription } = { provider }
    state.subscriptions.set(topic, slot)
    try {
      const group = serviceNameOf(registry, `on(${definition.name})`)
      slot.subscription = await provider.subscribe(
        { topic, group, prefetch: BROKER.prefetch },
        (delivery) => consume(registry, definition, delivery),
      )
      if (events.stopped) await slot.subscription.close()
    } catch (error) {
      state.subscriptions.delete(topic)
      if (error instanceof TemenosConfigError) throw error
      failed = true
      registry.logger.error('could not subscribe to a broker topic; trying again', {
        topic,
        err: error,
      })
    }
  }
  if (failed && !state.retryTimer && !events.stopped) {
    state.retryTimer = setTimeout(() => {
      state.retryTimer = undefined
      void bindSubscriptions(registry).catch((error: unknown) =>
        registry.logger.error('could not subscribe to a broker topic', { err: error }),
      )
    }, BROKER.resubscribeMs)
    state.retryTimer.unref?.()
  }
  startPruning(registry, state)
}

function hookStop(registry: Registry, state: BrokerState): void {
  if (state.stopHooked) return
  state.stopHooked = true
  eventsOf(registry).beforeStop.push(async () => {
    if (state.pruneTimer) clearInterval(state.pruneTimer)
    if (state.retryTimer) clearTimeout(state.retryTimer)
    state.pruneTimer = undefined
    state.retryTimer = undefined
    const open = [...state.subscriptions.values()]
    state.subscriptions.clear()
    await Promise.allSettled(open.map((slot) => slot.subscription?.close()))
  })
}

function startPruning(registry: Registry, state: BrokerState): void {
  const database = getProvider(registry, Database)
  if (state.pruneTimer || !database?.inbox) return
  const prune = async () => {
    const inbox = getProvider(registry, Database)?.inbox
    if (!inbox) return
    const work = async () => {
      await inbox.prune(new Date(Date.now() - BROKER.inboxRetentionMs))
    }
    try {
      if (database.tryLock) await database.tryLock('temenos:inbox-prune', work)
      else await work()
    } catch (error) {
      registry.logger.error('could not prune the inbox', { err: error })
    }
  }
  state.pruneTimer = setInterval(() => void prune(), BROKER.pruneIntervalMs)
  state.pruneTimer.unref?.()
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Handles one delivery: every listener of the event once, then tells the broker the outcome. */
export async function consume(
  registry: Registry,
  definition: EventDefinition,
  delivery: BrokerDelivery,
): Promise<BrokerOutcome> {
  const outcome = await decide(registry, definition, delivery)
  count(brokerStateOf(registry).handled, `${delivery.message.topic}\u0000${outcome.type}`)
  return outcome
}

const count = (map: Map<string, number>, key: string) => {
  // topics are declared in code, so the number of series stays bounded
  if (map.size < 1000 || map.has(key)) map.set(key, (map.get(key) ?? 0) + 1)
}

const escapeLabel = (value: string) =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')

/**
 * The broker lines of `/metrics`: messages published and handled (by outcome) by this instance,
 * and the dead letters of this service. Empty for an app with no broker.
 */
export async function renderBrokerMetrics(registry: Registry): Promise<string> {
  const provider = brokerOf(registry)
  if (!provider) return ''
  const state = brokerStateOf(registry)
  const out: string[] = []
  out.push('# HELP temenos_messages_published_total Messages this instance handed to the broker.')
  out.push('# TYPE temenos_messages_published_total counter')
  for (const [topic, n] of state.published)
    out.push(`temenos_messages_published_total{topic="${escapeLabel(topic)}"} ${n}`)
  out.push(
    '# HELP temenos_messages_handled_total Deliveries this instance handled, by outcome (ack, retry, dead).',
  )
  out.push('# TYPE temenos_messages_handled_total counter')
  for (const [key, n] of state.handled) {
    const [topic = '', outcome = ''] = key.split('\u0000')
    out.push(
      `temenos_messages_handled_total{topic="${escapeLabel(topic)}",outcome="${outcome}"} ${n}`,
    )
  }
  const name = getAppConfig(registry.app).service.name
  if (name) {
    try {
      const dead = await provider.deadLetters.count({ group: name })
      out.push('# HELP temenos_dead_letters Messages of this service in the dead-letter queue.')
      out.push('# TYPE temenos_dead_letters gauge')
      out.push(`temenos_dead_letters{service="${escapeLabel(name)}"} ${dead}`)
    } catch (error) {
      registry.logger.warn('could not count the dead letters for /metrics', { err: error })
    }
  }
  return `${out.join('\n')}\n`
}

/** Handles one delivery and says what the broker should do with it. */
async function decide(
  registry: Registry,
  definition: EventDefinition,
  delivery: BrokerDelivery,
): Promise<BrokerOutcome> {
  const { message, attempt } = delivery
  const log = registry.logger.child({ requestId: message.requestId ?? undefined })
  if (!Value.Check(definition.schema, message.payload)) {
    const reason = `the payload does not match ${definition.name} v${definition.version}: ${
      [...Value.Errors(definition.schema, message.payload)]
        .slice(0, 3)
        .map((e) => `${e.path.replace(/^\//, '').replaceAll('/', '.') || 'payload'}: ${e.message}`)
        .join('; ') || 'invalid'
    }`
    log.error('message moved to the dead-letter queue', {
      topic: message.topic,
      id: message.id,
      reason,
    })
    return { type: 'dead', reason }
  }
  const listeners = eventsOf(registry).listeners.get(definition.name) ?? []
  const failures: { key: string; error: unknown }[] = []
  const tracker = getProvider(registry, ErrorTracker)
  await Promise.all(
    listeners.map((listener) =>
      runBound(registry, { requestId: message.requestId, userId: message.actor }, () =>
        traced(
          `consume ${message.topic}`,
          {
            kind: 'consumer',
            headers: new Headers(message.headers as Record<string, string>),
            attributes: {
              'messaging.destination': message.topic,
              'messaging.message.id': message.id,
              'messaging.consumer': listener.key,
              'messaging.attempt': attempt,
            },
          },
          () => handleOnce(registry, listener, message),
          registry,
        ),
      ).catch((error: unknown) => {
        failures.push({ key: listener.key, error })
        const err = error instanceof Error ? error : new Error(String(error))
        log.error('event listener failed', {
          event: definition.name,
          listener: listener.key,
          attempt,
          err,
        })
        try {
          tracker?.capture(sanitizeError(err), { event: definition.name, listener: listener.key })
        } catch (trackerError) {
          registry.logger.error('error tracker failed', { err: trackerError })
        }
      }),
    ),
  )
  if (failures.length === 0) return { type: 'ack' }
  const reason = failures.map((f) => `${f.key}: ${errorText(f.error)}`).join('; ')
  if (attempt >= BROKER.attempts) {
    log.error('message moved to the dead-letter queue', {
      topic: message.topic,
      id: message.id,
      attempts: attempt,
      reason,
    })
    return { type: 'dead', reason }
  }
  return { type: 'retry', delayMs: brokerBackoffMs(attempt) }
}

/**
 * Runs one listener for a message unless its inbox says it already did. With an inbox table the
 * record and the listener's writes commit together; without one, a bounded in-memory set stands in.
 */
async function handleOnce(
  registry: Registry,
  listener: Listener,
  message: BrokerMessage,
): Promise<void> {
  const consumer = `${message.type}:${listener.key}`
  const handler = listener.handler as (payload: unknown) => unknown
  const database = getProvider(registry, Database)
  const inbox = database?.inbox
  if (database && inbox) {
    await transaction(async () => {
      const tx = activeTransaction(rawClient(database.client))
      if (!(await inbox.record(tx, consumer, message.id))) return
      await handler(message.payload)
    })
    return
  }
  if (process.env.NODE_ENV === 'production') {
    warnOnce(
      registry,
      'memory-inbox',
      'messages from the broker are de-duplicated in memory only: after a restart, or on another instance, a message delivered twice runs twice. Add an inbox table (inboxTable() from @temenosjs/drizzle) to make it durable.',
    )
  }
  const state = brokerStateOf(registry)
  const key = `${consumer}:${message.id}`
  if (state.memoryInbox.has(key)) return
  await handler(message.payload)
  state.memoryInbox.add(key)
  if (state.memoryInbox.size > BROKER.memoryInboxSize) {
    const oldest = state.memoryInbox.values().next()
    if (!oldest.done) state.memoryInbox.delete(oldest.value)
  }
}
