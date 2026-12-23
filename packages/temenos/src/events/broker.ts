import { Value } from '@sinclair/typebox/value'
import { getAppConfig } from '../app/config'
import {
  type AuthUser,
  getContext,
  type PendingEvent,
  type RequestContext,
  rootContext,
} from '../context'
import { generateRequestId, namesSagaStep } from '../context/request-id'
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
import { getProvider, type Registry, warnOnce, withinTime } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import {
  MESSAGE_SIGNATURE_HEADER,
  MESSAGE_TENANT_HEADER,
  MESSAGE_USER_HEADER,
  serviceSecrets,
  signMessage,
  signMessageTenant,
  signMessageUser,
  verifyMessage,
  verifyMessageTenant,
  verifyMessageUser,
} from '../services/token'
import { formatBytes } from '../size'
import { TENANT_ID } from '../tenant/validate'
import { injectTrace, traced } from '../tracing'
import { eventsOf, type Listener, startRelay } from './engine'
import { type EventDefinition, encryptedFields } from './index'
import { ENCRYPTED_HEADER, openFields, sealFields } from './secure'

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
  /**
   * Longest wait of an ordered message for the one before it with the same key to reach the broker;
   * after it, the message goes back to the outbox to keep its place (ADR-112).
   */
  orderWaitMs: 10_000,
  /**
   * How long an ordered message whose publish failed holds back the later ones of its key on this
   * instance (renewed at each failure); past it, another instance is taken to have published it.
   */
  orderHoldMs: 120_000,
  /** While the database does not answer, how often an instance checks it again (ADR-123). */
  pauseCheckMs: 2_000,
  /** When a message that failed because the database was down is delivered again. */
  pausedRetryMs: 5_000,
  /** How long the database has to answer the check before it counts as down. */
  pingTimeoutMs: 2_000,
  /**
   * A message still being handled after this long gets the database checked: when it does not
   * answer (a database that hangs instead of refusing), a warning says why the log went quiet.
   */
  stalledMs: 10_000,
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

/** Where an app keeps an event's listeners: the topic for a versioned event (v1 and v2 differ). */
export const listenerKeyOf = (definition: Pick<EventDefinition, 'name' | 'version'>): string =>
  definition.version === undefined ? definition.name : topicOf(definition)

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
  /** A message is stuck on a database that does not answer (warned once, until one finishes). */
  stalled?: boolean
  retryTimer: ReturnType<typeof setTimeout> | undefined
  publisher: boolean
  stopHooked: boolean
  /** `/metrics` counters: published by topic, handled by topic and outcome. */
  readonly published: Map<string, number>
  readonly handled: Map<string, number>
  /** Ordered publishing: the last place taken per topic and key, and the place of each message. */
  readonly orderTails: Map<string, Promise<boolean>>
  readonly orderSlots: Map<string, OrderSlot>
  /** Ordered messages whose publish failed, per topic and key: later ones of the key wait for them. */
  readonly unpublished: Map<string, Map<string, { occurredAt: string; until: number }>>
  /** Messages being handled now, and the ones waiting for a free place (ADR-123). */
  active: number
  readonly waiting: Array<() => void>
  /** Set while the database does not answer: subscriptions are closed until it does. */
  pauseTimer: ReturnType<typeof setInterval> | undefined
}

/** A message's place in the publishing order of its key. */
interface OrderSlot {
  /** Resolves true once the message before it reached the broker (false: it did not, yet). */
  readonly previous: Promise<boolean>
  settle(published: boolean): void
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
      orderTails: new Map(),
      orderSlots: new Map(),
      unpublished: new Map(),
      active: 0,
      waiting: [],
      pauseTimer: undefined,
    }
    states.set(registry, state)
    const own = state
    // started again after a shutdown: subscribe again once the plugins (the broker among them) start
    registry.reopen.push(() => {
      own.stopHooked = false
      if (own.definitions.size === 0) return
      const events = eventsOf(registry)
      const work = (async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        await registry.startQueue.catch(() => undefined)
        await bindSubscriptions(registry).catch((error: unknown) =>
          registry.logger.error('could not subscribe to the broker again', { err: error }),
        )
      })()
      events.inflight.add(work)
      void work.finally(() => events.inflight.delete(work))
    })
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

/**
 * Takes the next place in the publishing order of a message's key. Places are taken when the
 * emitting transaction commits (commit order), or when the relay hands the message over.
 */
const orderKeyOf = (message: BrokerMessage) => `${message.topic}\u0000${message.key}`

function reserve(state: BrokerState, message: BrokerMessage): OrderSlot {
  const existing = state.orderSlots.get(message.id)
  if (existing) return existing
  const key = orderKeyOf(message)
  const previous = state.orderTails.get(key) ?? Promise.resolve(true)
  let resolve: (published: boolean) => void = () => undefined
  const result = new Promise<boolean>((r) => {
    resolve = r
  })
  // a place whose message never comes (its delivery failed before publishing) frees the key
  const timer = setTimeout(() => resolve(false), BROKER.orderWaitMs)
  timer.unref?.()
  const slot: OrderSlot = {
    previous,
    settle(published) {
      clearTimeout(timer)
      resolve(published)
    },
  }
  state.orderTails.set(key, result)
  state.orderSlots.set(message.id, slot)
  void result.then(() => {
    state.orderSlots.delete(message.id)
    if (state.orderTails.get(key) === result) state.orderTails.delete(key)
  })
  return slot
}

/** Waits for `promise`, at most `ms`; resolves `fallback` after that. */
const within = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    timer.unref?.()
    void promise.then((value) => {
      clearTimeout(timer)
      resolve(value)
    })
  })

/** Registers the outbox listener that hands waiting messages to the broker (once per app). */
function ensurePublisher(registry: Registry): void {
  const state = brokerStateOf(registry)
  if (state.publisher) return
  state.publisher = true
  const publish = async (message: BrokerMessage) => {
    const provider = brokerOf(registry)
    if (!provider) throw new Error('no Broker provider is installed to publish to')
    await provider.publish(message)
    count(state.published, message.topic)
  }
  const listener: Listener = {
    key: 'broker',
    persistent: true,
    handler: (async (message: BrokerMessage) => {
      if (message.key === undefined) return publish(message)
      // an ordered message waits for the one before it with the same key (ADR-112)
      const slot = reserve(state, message)
      const key = orderKeyOf(message)
      let published = false
      try {
        // first the messages ahead of it in this instance, then any that failed to publish earlier
        const ready = await within(slot.previous, BROKER.orderWaitMs, false)
        const now = Date.now()
        const earlier = [...(state.unpublished.get(key) ?? [])].some(
          ([id, hold]) =>
            id !== message.id && hold.until > now && hold.occurredAt < message.occurredAt,
        )
        if (!ready || earlier) {
          throw new Error(
            `an earlier message of ${message.type} with key '${message.key}' has not reached the broker yet; this one waits its turn`,
          )
        }
        await publish(message)
        published = true
      } finally {
        slot.settle(published)
        const holds = state.unpublished.get(key) ?? new Map()
        if (published) holds.delete(message.id)
        else
          holds.set(message.id, {
            occurredAt: message.occurredAt,
            until: Date.now() + BROKER.orderHoldMs,
          })
        for (const [id, hold] of holds) if (hold.until <= Date.now()) holds.delete(id)
        if (holds.size > 0) state.unpublished.set(key, holds)
        else state.unpublished.delete(key)
      }
    }) as Listener['handler'],
  }
  const events = eventsOf(registry)
  events.listeners.set(PUBLISH_EVENT, [listener])
  events.committed = (entries) => {
    for (const entry of entries) {
      const message = entry.payload as BrokerMessage
      if (entry.name === PUBLISH_EVENT && message.key !== undefined) reserve(state, message)
    }
  }
  startRelay(registry)
}

let lastOccurredAt = 0
/** The emit time, strictly increasing in this process, so two emits of one key never tie. */
function nextOccurredAt(): number {
  lastOccurredAt = Math.max(Date.now(), lastOccurredAt + 1)
  return lastOccurredAt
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
    occurredAt: new Date(nextOccurredAt()).toISOString(),
    source: serviceNameOf(registry, `emit(${definition.name})`),
    requestId: context.requestId,
    actor: context.user?.id ?? null,
    headers: Object.fromEntries(headers),
    // fields marked encrypt: true leave the service encrypted with the system's message key
    payload: sealFields(encryptedFields.get(definition) ?? [], payload),
    ...(definition.orderKey === undefined
      ? {}
      : { key: String((payload as Record<string, unknown>)[definition.orderKey]) }),
  }
  if (encryptedFields.has(definition)) {
    ;(message.headers as Record<string, string>)[ENCRYPTED_HEADER] = '1'
  }
  // the acting user travels whole and signed, so the consumer gets the same user (§7)
  const secret = context.user ? serviceSecrets()[0] : undefined
  if (context.user && secret) {
    ;(message.headers as Record<string, string>)[MESSAGE_USER_HEADER] = signMessageUser(
      message.id,
      context.user,
      secret,
    )
  }
  // so does the tenant: the consumer works for the same one (ADR-121). Without a system secret it
  // travels unsigned, as the user's id does
  if (context.tenantId) {
    const tenantSecret = serviceSecrets()[0]
    ;(message.headers as Record<string, string>)[MESSAGE_TENANT_HEADER] = tenantSecret
      ? signMessageTenant(message.id, context.tenantId, tenantSecret)
      : context.tenantId
  }
  // the message itself is signed as well, as it leaves: a saga takes a message as the answer of a
  // step only when a service of the system published it
  const messageSecret = serviceSecrets()[0]
  if (messageSecret) {
    ;(message.headers as Record<string, string>)[MESSAGE_SIGNATURE_HEADER] = signMessage(
      message,
      messageSecret,
    )
  }
  checkMessageSize(registry, definition, message)
  return {
    id: message.id,
    name: PUBLISH_EVENT,
    payload: message,
    requestId: message.requestId,
    userId: message.actor,
  }
}

/**
 * Refuses a message larger than `service.maxMessageSize` when it is emitted (ADR-130): a broker
 * refuses it on every try, so in the outbox it would hold back the messages after it for ever.
 */
function checkMessageSize(registry: Registry, definition: EventDefinition, message: BrokerMessage) {
  const limit = getAppConfig(registry.app).service.maxMessageSize
  // a string's UTF-16 length is a lower bound of its UTF-8 bytes; measure exactly only near the limit
  const text = JSON.stringify(message)
  if (text.length * 3 <= limit) return
  const size = Buffer.byteLength(text)
  if (size <= limit) return
  const kind = (definition as { kind?: string }).kind === 'command' ? 'send' : 'emit'
  throw new TemenosConfigError(
    `${kind}(${definition.name}): the message is ${formatBytes(size)}, over the ${formatBytes(limit)} a message to the broker may be (createApp({ service: { maxMessageSize } })). Send ids and let consumers read the rest, or put large data in storage and send its key.`,
  )
}

/** The versioned event or command this app listens to on `topic`, if any. */
export function definitionOfTopic(registry: Registry, topic: string): EventDefinition | undefined {
  return brokerStateOf(registry).definitions.get(topic)
}

/** Remembers a versioned event that has a listener, so `bindSubscriptions` subscribes to it. */
export function noteListened(registry: Registry, definition: EventDefinition): void {
  brokerStateOf(registry).definitions.set(topicOf(definition), definition)
  const events = eventsOf(registry)
  const work = (async () => {
    // the broker plugin starts first when it was added first; wait for plugins already starting
    await registry.startQueue.catch(() => undefined)
    await bindSubscriptions(registry).catch((error: unknown) => {
      // a configuration mistake: nothing would ever be consumed, so say it loudly
      registry.logger.error('could not subscribe to the broker', { err: error })
    })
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
  // paused while the database does not answer: the pause subscribes again when it ends
  if (state.pauseTimer) return
  hookStop(registry, state)
  ensurePublisher(registry)
  let failed = false
  for (const definition of state.definitions.values()) {
    const topic = topicOf(definition)
    if (state.subscriptions.get(topic)?.provider === provider) continue
    const slot: { provider: BrokerProvider; subscription?: BrokerSubscription } = { provider }
    state.subscriptions.set(topic, slot)
    try {
      const command = definition as { kind?: string; owner?: string }
      const group = serviceNameOf(
        registry,
        `${command.kind === 'command' ? 'handle' : 'on'}(${definition.name})`,
      )
      if (command.kind === 'command' && command.owner !== group) {
        throw new TemenosConfigError(
          `handle(${definition.name}) is in the '${group}' service, but the command belongs to '${command.owner}' (command(…, { owner })). Handle it in ${command.owner}, or change its owner in the contracts package.`,
        )
      }
      slot.subscription = await provider.subscribe(
        {
          topic,
          group,
          // no subscription takes more than the instance can handle at once (ADR-123)
          prefetch: Math.min(BROKER.prefetch, getAppConfig(registry.app).service.concurrency),
          ...(definition.orderKey === undefined ? {} : { ordered: true }),
        },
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
    if (state.pauseTimer) clearInterval(state.pauseTimer)
    state.pruneTimer = undefined
    state.retryTimer = undefined
    state.pauseTimer = undefined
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
  const state = brokerStateOf(registry)
  // taken before the pause closed its subscription: back to the broker, untouched
  if (state.pauseTimer) return { type: 'retry', delayMs: BROKER.pausedRetryMs }
  await takePlace(registry, state)
  let outcome: BrokerOutcome
  try {
    outcome = await decide(registry, definition, delivery)
  } finally {
    state.active--
    state.waiting.shift()?.()
  }
  count(state.handled, `${delivery.message.topic}\u0000${outcome.type}`)
  return outcome
}

/** Waits for one of the instance's places for messages (`createApp({ service: { concurrency } })`). */
async function takePlace(registry: Registry, state: BrokerState): Promise<void> {
  const limit = getAppConfig(registry.app).service.concurrency
  while (state.active >= limit) await new Promise<void>((resolve) => state.waiting.push(resolve))
  state.active++
}

/** `true` when the app has a database and it does not answer a ping in time. */
async function databaseDown(registry: Registry): Promise<boolean> {
  const database = getProvider(registry, Database)
  if (!database) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      database.ping(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer')), BROKER.pingTimeoutMs)
      }),
    ])
    return false
  } catch {
    return true
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Stops taking messages while the database does not answer (ADR-123): the subscriptions close, so
 * messages wait in the broker instead of failing their way to the dead-letter queue, and open
 * again once a ping answers.
 */
function pauseConsuming(registry: Registry, state: BrokerState): void {
  if (state.pauseTimer || eventsOf(registry).stopped) return
  registry.logger.warn(
    'the database does not answer: this instance stops taking messages until it does',
  )
  const open = [...state.subscriptions.values()]
  state.subscriptions.clear()
  // not awaited: a subscription's close waits for the handlers in progress, this one among them
  void Promise.allSettled(open.map((slot) => slot.subscription?.close()))
  let checking = false
  state.pauseTimer = setInterval(async () => {
    if (checking) return
    checking = true
    try {
      if (await databaseDown(registry)) return
      clearInterval(state.pauseTimer)
      state.pauseTimer = undefined
      registry.logger.info('the database answers again: taking messages')
      await bindSubscriptions(registry).catch((error: unknown) =>
        registry.logger.error('could not subscribe to the broker again', { err: error }),
      )
    } finally {
      checking = false
    }
  }, BROKER.pauseCheckMs)
  state.pauseTimer.unref?.()
}

/** `true` while this instance does not take messages because its database does not answer. */
export function messagingPaused(registry: Registry): boolean {
  return brokerStateOf(registry).pauseTimer !== undefined
}

const count = (map: Map<string, number>, key: string) => {
  // topics are declared in code, so the number of series stays bounded
  if (map.size < 1000 || map.has(key)) map.set(key, (map.get(key) ?? 0) + 1)
}

const escapeLabel = (value: string) =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')

const ageSeconds = (oldestAt: Date | null) =>
  oldestAt ? Math.max(0, (Date.now() - oldestAt.getTime()) / 1000).toFixed(3) : '0'

/** Figures `/metrics` could not read on its last try, per app: warned about once, not every scrape. */
const unreadableFigures = new WeakMap<Registry, Set<string>>()

function unreadable(registry: Registry, figure: string, error: unknown): void {
  let failing = unreadableFigures.get(registry)
  if (!failing) {
    failing = new Set()
    unreadableFigures.set(registry, failing)
  }
  if (failing.has(figure)) return
  failing.add(figure)
  registry.logger.warn(`/metrics leaves out ${figure} until it can be read again`, { err: error })
}

function readable(registry: Registry, figure: string): void {
  if (unreadableFigures.get(registry)?.delete(figure)) {
    registry.logger.info(`/metrics reads ${figure} again`)
  }
}

/** How long `/metrics` waits for one figure from the database or the broker (ADR-130). */
export const METRICS_READ_TIMEOUT_MS = 2_000

/**
 * The messaging lines of `/metrics`: the outbox backlog (when the database offers it), and with a
 * broker, messages published and handled (by outcome) by this instance, this service's consumer
 * backlog per topic and its dead letters (ADR-111, ADR-112). Empty when there is nothing to show.
 */
export async function renderBrokerMetrics(registry: Registry): Promise<string> {
  const out: string[] = []
  const outbox = getProvider(registry, Database)?.outbox
  const provider = brokerOf(registry)
  const name = getAppConfig(registry.app).service.name
  const state = brokerStateOf(registry)
  // every figure read from the database or the broker is asked for at once, each within a time limit:
  // a database that hangs leaves its lines out instead of hanging the scrape (ADR-130)
  const read = <T>(work: () => Promise<T> | undefined, what: string) =>
    withinTime(Promise.resolve().then(work), METRICS_READ_TIMEOUT_MS, what)
  const outboxBacklog = outbox?.backlog
    ? read(() => outbox.backlog?.(), 'the outbox backlog')
    : undefined
  const consumerBacklogs =
    provider && name && provider.backlog
      ? [...state.definitions.values()].map((definition) => {
          const topic = topicOf(definition)
          return {
            topic,
            backlog: read(() => provider.backlog?.({ topic, group: name }), 'the consumer backlog'),
          }
        })
      : undefined
  const deadLetters =
    provider && name
      ? read(() => provider.deadLetters.count({ group: name }), 'the dead-letter count')
      : undefined
  // none of them may reject unhandled while another is awaited
  for (const work of [
    outboxBacklog,
    deadLetters,
    ...(consumerBacklogs ?? []).map((c) => c.backlog),
  ])
    work?.catch(() => undefined)
  if (outboxBacklog) {
    try {
      const backlog = (await outboxBacklog) as { pending: number; oldestAt: Date | null }
      readable(registry, 'the outbox backlog')
      out.push('# HELP temenos_outbox_pending Events and messages stored and not delivered yet.')
      out.push('# TYPE temenos_outbox_pending gauge')
      out.push(`temenos_outbox_pending ${backlog.pending}`)
      out.push(
        '# HELP temenos_outbox_lag_seconds Age of the oldest event not delivered yet (0 when none waits).',
      )
      out.push('# TYPE temenos_outbox_lag_seconds gauge')
      out.push(`temenos_outbox_lag_seconds ${ageSeconds(backlog.oldestAt)}`)
    } catch (error) {
      unreadable(registry, 'the outbox backlog', error)
    }
  }
  if (!provider) return out.length > 0 ? `${out.join('\n')}\n` : ''
  out.push(
    '# HELP temenos_messages_in_progress Messages this instance is handling now (at most its concurrency).',
  )
  out.push('# TYPE temenos_messages_in_progress gauge')
  out.push(`temenos_messages_in_progress ${state.active}`)
  out.push(
    '# HELP temenos_messaging_paused 1 while this instance takes no messages because its database does not answer.',
  )
  out.push('# TYPE temenos_messaging_paused gauge')
  out.push(`temenos_messaging_paused ${state.pauseTimer ? 1 : 0}`)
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
  if (consumerBacklogs) {
    const pending: string[] = []
    const lag: string[] = []
    for (const { topic, backlog: reading } of consumerBacklogs) {
      try {
        const backlog = (await reading) as { pending: number; oldestAt: Date | null }
        readable(registry, `the consumer backlog of ${topic}`)
        pending.push(`temenos_consumer_pending{topic="${escapeLabel(topic)}"} ${backlog.pending}`)
        lag.push(
          `temenos_consumer_lag_seconds{topic="${escapeLabel(topic)}"} ${ageSeconds(backlog.oldestAt)}`,
        )
      } catch (error) {
        unreadable(registry, `the consumer backlog of ${topic}`, error)
      }
    }
    out.push(
      '# HELP temenos_consumer_pending Messages waiting for this service on the broker, by topic.',
    )
    out.push('# TYPE temenos_consumer_pending gauge')
    out.push(...pending)
    out.push(
      '# HELP temenos_consumer_lag_seconds Age of the oldest message waiting for this service, by topic (0 when none waits or the broker cannot tell).',
    )
    out.push('# TYPE temenos_consumer_lag_seconds gauge')
    out.push(...lag)
  }
  if (name && deadLetters) {
    try {
      const dead = await deadLetters
      readable(registry, 'the dead-letter count')
      out.push('# HELP temenos_dead_letters Messages of this service in the dead-letter queue.')
      out.push('# TYPE temenos_dead_letters gauge')
      out.push(`temenos_dead_letters{service="${escapeLabel(name)}"} ${dead}`)
    } catch (error) {
      unreadable(registry, 'the dead-letter count', error)
    }
  }
  return `${out.join('\n')}\n`
}

/**
 * Who a message's work runs as: the signed user of its header (with the user's roles and the rest).
 * Without a system secret nothing can be signed, so it is just the `actor` id. With one, an `actor`
 * that no accepted secret signed is `false`: anyone who can write to the broker could name any
 * user, so the message must not run (as the tenant, ADR-197).
 */
export function actingUser(
  message: BrokerMessage,
): { user: AuthUser | null; userId: string | null } | false {
  const header = message.headers?.[MESSAGE_USER_HEADER]
  const secrets = serviceSecrets()
  if (typeof header === 'string') {
    const user = verifyMessageUser(message.id, header, secrets)
    if (user && user.id === message.actor) return { user, userId: user.id }
  }
  if (secrets.length > 0 && message.actor) return false
  return { user: null, userId: message.actor }
}

/**
 * The tenant a message's work runs for: its `temenos-tenant` header, checked with the system secret
 * when there is one. `false` when the header does not check: the message must not run.
 */
export function messageTenant(message: BrokerMessage): string | null | false {
  const header = message.headers?.[MESSAGE_TENANT_HEADER]
  if (typeof header !== 'string') return null
  const secrets = serviceSecrets()
  if (secrets.length === 0) return TENANT_ID.test(header) ? header : false
  return verifyMessageTenant(message.id, header, secrets)
}

/**
 * Whether a message carries a signature of this system over its id, topic, type, request id and
 * payload: a service that holds `SERVICE_SECRET` published it as it is. Always `false` without a
 * secret, where nothing can be signed.
 */
export function messageSigned(message: BrokerMessage): boolean {
  const header = message.headers?.[MESSAGE_SIGNATURE_HEADER]
  const secrets = serviceSecrets()
  return typeof header === 'string' && secrets.length > 0 && verifyMessage(message, header, secrets)
}

/**
 * For the deploy that first signs messages: a time (ISO 8601, at most 31 days ahead) until which a
 * message without a signature (from a service still on an older version) may answer a saga step.
 */
export const UNSIGNED_REPLIES_UNTIL = 'SAGAS_UNSIGNED_REPLIES_UNTIL'
const UNSIGNED_WINDOW_MS = 31 * 24 * 60 * 60 * 1000

/** Whether unsigned messages may still answer saga steps (see `UNSIGNED_REPLIES_UNTIL`). */
function unsignedRepliesAccepted(registry: Registry): boolean {
  const raw = process.env[UNSIGNED_REPLIES_UNTIL]?.trim()
  if (!raw) return false
  const until = Date.parse(raw)
  const now = Date.now()
  if (Number.isNaN(until) || until - now > UNSIGNED_WINDOW_MS) {
    warnOnce(
      registry,
      'sagas-unsigned-until',
      `${UNSIGNED_REPLIES_UNTIL} is ignored: give an ISO 8601 time at most 31 days ahead, such as 2027-01-31T00:00:00Z. It is for services still on an older version during an upgrade, not a permanent setting.`,
    )
    return false
  }
  return now < until
}

/** The message each piece of work was started by, and whether it may answer a saga step (asked once, when needed). */
const deliveries = new WeakMap<RequestContext, { topic: string; id: string; trusted(): boolean }>()

/**
 * The message the current work was started by when that message may not move a saga: the system
 * has a secret and the message is not signed with it. `undefined` for a signed message, for work no
 * message started (an event of this same process), and where there is no secret.
 */
export function untrustedMessageOf(
  context: RequestContext | undefined,
): { topic: string; id: string } | undefined {
  const delivery = context && deliveries.get(rootContext(context))
  return delivery && !delivery.trusted() ? { topic: delivery.topic, id: delivery.id } : undefined
}

/**
 * Whether a message may answer a saga step. Without a system secret every message may (nothing can
 * be signed); with one, only a signed message, or any message during the upgrade window.
 */
function mayAnswerSagas(registry: Registry, message: BrokerMessage): boolean {
  if (serviceSecrets().length === 0) return true
  return messageSigned(message) || unsignedRepliesAccepted(registry)
}

/** Handles one delivery and says what the broker should do with it. */
async function decide(
  registry: Registry,
  definition: EventDefinition,
  delivery: BrokerDelivery,
): Promise<BrokerOutcome> {
  const { attempt } = delivery
  const started = performance.now()
  const log = registry.logger.child({ requestId: delivery.message.requestId ?? undefined })
  let message = delivery.message
  if (message.headers?.[ENCRYPTED_HEADER]) {
    try {
      message = {
        ...message,
        payload: openFields(encryptedFields.get(definition) ?? [], message.payload),
      }
    } catch (error) {
      const reason = `could not decrypt the message: ${errorText(error)}`
      log.error('message moved to the dead-letter queue', {
        topic: message.topic,
        id: message.id,
        reason,
      })
      return { type: 'dead', reason }
    }
  }
  const tenantId = messageTenant(message)
  if (tenantId === false) {
    // running it as no tenant (or another) could read or write the wrong tenant's data
    const reason = 'the tenant header is not signed by this system (SERVICE_SECRET)'
    log.error('message moved to the dead-letter queue', {
      topic: message.topic,
      id: message.id,
      reason,
    })
    return { type: 'dead', reason }
  }
  const acting = actingUser(message)
  if (acting === false) {
    // running it as that user would let anyone who can write to the broker act as anybody
    const reason = 'the acting user is not signed by this system (SERVICE_SECRET)'
    log.error('message moved to the dead-letter queue', {
      topic: message.topic,
      id: message.id,
      reason,
    })
    return { type: 'dead', reason }
  }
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
  const listeners = eventsOf(registry).listeners.get(listenerKeyOf(definition)) ?? []
  const failures: { key: string; error: unknown }[] = []
  const tracker = getProvider(registry, ErrorTracker)
  const state = brokerStateOf(registry)
  const watch = setTimeout(async () => {
    if (state.stalled || !(await databaseDown(registry))) return
    state.stalled = true
    log.warn('the database does not answer: messages wait until it does', {
      topic: message.topic,
      id: message.id,
      waitedMs: BROKER.stalledMs,
    })
  }, BROKER.stalledMs)
  watch.unref?.()
  // A request id that names a saga step makes what the listeners emit an answer to that step, so
  // it is kept only from a message a service of the system signed; so is the right to answer a
  // step at all (read by the saga's own listener).
  // (checked on the message as it was delivered, before any field was decrypted)
  let verdict: boolean | undefined
  const trusted = () => {
    verdict ??= mayAnswerSagas(registry, delivery.message)
    return verdict
  }
  const requestId =
    namesSagaStep(message.requestId) && !trusted() ? generateRequestId() : message.requestId
  await Promise.all(
    listeners.map((listener) =>
      runBound(
        registry,
        {
          requestId,
          tenantId,
          ...acting,
          event: { id: message.id },
          work: `message ${message.topic}`,
        },
        () =>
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
            () => {
              const context = getContext()
              if (context) {
                deliveries.set(rootContext(context), {
                  topic: message.topic,
                  id: message.id,
                  trusted,
                })
              }
              return handleOnce(registry, listener, message)
            },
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
  clearTimeout(watch)
  if (state.stalled && failures.length === 0) {
    state.stalled = false
    log.info('the database answers again: messages are handled')
  }
  if (failures.length === 0) {
    // one line per handled message, so the flow across services shows in the log (tmn dev --all)
    log.info('message handled', {
      topic: message.topic,
      id: message.id,
      from: message.source,
      listeners: listeners.length,
      attempt,
      durationMs: Math.round(performance.now() - started),
    })
    return { type: 'ack' }
  }
  const reason = failures.map((f) => `${f.key}: ${errorText(f.error)}`).join('; ')
  // the database is down, not the message: keep it, and stop taking more until it is back
  if (await databaseDown(registry)) {
    log.warn('message not handled: the database does not answer; it will be delivered again', {
      topic: message.topic,
      id: message.id,
      attempt,
    })
    pauseConsuming(registry, brokerStateOf(registry))
    return { type: 'retry', delayMs: BROKER.pausedRetryMs }
  }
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
