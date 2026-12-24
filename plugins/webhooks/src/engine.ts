import { createHash, randomUUID } from 'node:crypto'
import { emit, event, type Logger, metrics, t } from 'temenos'
import { decrypt } from 'temenos/crypto'
import type { Resolve } from './address'
import { type PostResult, post } from './post'
import type { StoredDelivery, StoredEndpoint, WebhookAttempt, WebhookStore } from './store'

/** Tries kept in a delivery's log. */
const LOG_SIZE = 20
/** Longest wait an endpoint can ask for with `Retry-After`. */
const RETRY_AFTER_CAP_MS = 24 * 3_600_000

/**
 * Emitted when an endpoint is switched off because every delivery failed for `disableAfter`, or
 * because it answered `410 Gone`. Listen to it to tell the customer.
 *
 * @example
 * export const webhookListeners = on(WebhookEndpointDisabled, async function tellOwner({ owner, url }) {
 *   await mail.queue({ to: await adminEmailOf(owner), subject: 'Webhook switched off', text: url })
 * })
 */
export const WebhookEndpointDisabled = event(
  'webhooks.endpoint-disabled',
  t.Object({
    endpointId: t.String(),
    owner: t.String(),
    url: t.String(),
    reason: t.String(),
  }),
)

const outcomes = metrics.counter('webhook_deliveries_total', {
  help: 'Tries of outgoing webhooks by outcome: delivered, retried or failed for good',
  labels: ['outcome'],
})

export interface EngineSettings {
  store: WebhookStore
  retryMs: readonly number[]
  timeoutMs: number
  concurrency: number
  perEndpoint: number
  disableAfterMs: number | null
  allowInternal: boolean
  userAgent: string
  resolve?: Resolve | undefined
}

/** The secrets a delivery is signed with now: the current one, and the old one during a rotation. */
function secretsOf(endpoint: StoredEndpoint, now: Date): string[] {
  const secrets = [decrypt(endpoint.secret)]
  if (endpoint.previousSecret && endpoint.previousSecretUntil && endpoint.previousSecretUntil > now)
    secrets.push(decrypt(endpoint.previousSecret))
  return secrets
}

/** A delivery's id: the same for one message and endpoint, so a listener that runs twice adds one. */
export const deliveryId = (messageId: string, endpointId: string): string =>
  `dlv_${createHash('sha256').update(`${messageId}:${endpointId}`).digest('hex').slice(0, 32)}`

/** A new pending delivery, due now. */
export function newDelivery(
  endpoint: Pick<StoredEndpoint, 'id' | 'owner'>,
  message: { id: string; type: string; data: unknown; at: Date },
): StoredDelivery {
  return {
    id: deliveryId(message.id, endpoint.id),
    endpointId: endpoint.id,
    owner: endpoint.owner,
    messageId: message.id,
    eventType: message.type,
    body: JSON.stringify({
      type: message.type,
      timestamp: message.at.toISOString(),
      data: message.data ?? null,
    }),
    status: 'pending',
    attempts: 0,
    nextAttemptAt: message.at,
    lockedBy: null,
    lockedUntil: null,
    log: [],
    createdAt: message.at,
    finishedAt: null,
  }
}

/** Failures in a row after which an endpoint is given a pause. */
const PAUSE_AFTER = 3
/** The first pause; each further failure doubles it, up to `PAUSE_MAX_MS`. */
const PAUSE_MS = 5_000
const PAUSE_MAX_MS = 5 * 60_000
/** Endpoints whose failures are remembered at a time. */
const HEALTH_SIZE = 10_000

/**
 * Takes due deliveries from the store and sends them, a few at a time per endpoint, and with a
 * fair share per owner: an owner with many slow endpoints cannot hold up the others.
 */
export function createEngine(settings: EngineSettings) {
  const { store } = settings
  const inflight = new Set<Promise<void>>()
  /** Deliveries being sent now, by endpoint: a slow endpoint cannot take every slot. */
  const busy = new Map<string, number>()
  /** And by owner. */
  const busyOwners = new Map<string, number>()
  /**
   * What every owner may use at once. An owner goes past it only while this many places stay
   * free, so another owner's delivery never waits behind one owner's slow endpoints.
   */
  const share = Math.max(1, Math.ceil(settings.concurrency / 5))
  /**
   * Endpoints that failed several times in a row: until `until` nothing is sent to them, then one
   * delivery at a time until one succeeds. Their deliveries stay due and lose no try while they wait.
   */
  const health = new Map<string, { failures: number; until: number }>()
  const failed = (endpointId: string, now: number) => {
    const entry = health.get(endpointId) ?? { failures: 0, until: 0 }
    // already paused: a delivery that was on its way when the pause began does not lengthen it
    if (entry.failures >= PAUSE_AFTER && entry.until > now) return
    entry.failures++
    if (entry.failures >= PAUSE_AFTER) {
      entry.until =
        now + Math.min(PAUSE_MS * 2 ** Math.min(entry.failures - PAUSE_AFTER, 10), PAUSE_MAX_MS)
    }
    health.delete(endpointId)
    health.set(endpointId, entry)
    if (health.size > HEALTH_SIZE) health.delete(health.keys().next().value as string)
  }
  /** How many deliveries the endpoint may have open now. */
  const placesOf = (endpointId: string, now: number, paced: boolean): number => {
    const entry = paced ? health.get(endpointId) : undefined
    if (!entry || entry.failures < PAUSE_AFTER) return settings.perEndpoint
    return entry.until > now ? 0 : 1
  }
  /** Told when a delivery finishes, so the next one can take its place. */
  let onFree: () => void = () => {}

  async function disable(endpoint: StoredEndpoint, reason: string, log: Logger): Promise<void> {
    const now = new Date()
    const changed = await store.updateEndpoint(
      endpoint.id,
      { disabledAt: now, disabledReason: reason, updatedAt: now },
      { onlyEnabled: true },
    )
    if (!changed) return
    log.warn('webhook endpoint disabled', { endpoint: endpoint.id, owner: endpoint.owner, reason })
    emit(WebhookEndpointDisabled, {
      endpointId: endpoint.id,
      owner: endpoint.owner,
      url: endpoint.url,
      reason,
    })
  }

  async function settle(
    delivery: StoredDelivery,
    endpoint: StoredEndpoint,
    result: PostResult,
    log: Logger,
  ): Promise<void> {
    const now = new Date()
    const { retryAfterMs, ...entry } = result
    const attempts = delivery.attempts + 1
    const history: WebhookAttempt[] = [...delivery.log, entry].slice(-LOG_SIZE)
    const unlocked = { attempts, log: history, lockedBy: null, lockedUntil: null }
    const mine = { lockedBy: delivery.lockedBy as string }

    if (result.error === null) {
      await store.updateDelivery(
        delivery.id,
        { ...unlocked, status: 'delivered', nextAttemptAt: null, finishedAt: now },
        mine,
      )
      health.delete(endpoint.id)
      if (endpoint.failingSince) await store.updateEndpoint(endpoint.id, { failingSince: null })
      outcomes.inc({ outcome: 'delivered' })
      return
    }
    failed(endpoint.id, now.getTime())

    const gone = result.status === 410
    const wait = settings.retryMs[attempts - 1]
    const again = !gone && wait !== undefined
    // up to 10 % later, so a customer's outage does not end in every retry arriving at once
    const delay = again
      ? Math.max(wait * (1 + Math.random() / 10), Math.min(retryAfterMs ?? 0, RETRY_AFTER_CAP_MS))
      : 0
    await store.updateDelivery(
      delivery.id,
      again
        ? { ...unlocked, nextAttemptAt: new Date(now.getTime() + delay) }
        : { ...unlocked, status: 'failed', nextAttemptAt: null, finishedAt: now },
      mine,
    )
    outcomes.inc({ outcome: again ? 'retried' : 'failed' })
    log[again ? 'info' : 'warn'](again ? 'webhook failed, will retry' : 'webhook given up', {
      delivery: delivery.id,
      endpoint: endpoint.id,
      event: delivery.eventType,
      attempt: attempts,
      reason: result.error,
    })
    if (gone) return disable(endpoint, 'the endpoint answered 410 Gone', log)
    if (!endpoint.failingSince) {
      await store.updateEndpoint(endpoint.id, { failingSince: now })
    } else if (
      settings.disableAfterMs !== null &&
      now.getTime() - endpoint.failingSince.getTime() >= settings.disableAfterMs
    ) {
      await disable(
        endpoint,
        `every delivery has failed since ${endpoint.failingSince.toISOString()}`,
        log,
      )
    }
  }

  async function send(delivery: StoredDelivery, log: Logger): Promise<void> {
    const endpoint = await store.getEndpoint(delivery.endpointId)
    if (!endpoint || endpoint.disabledAt) health.delete(delivery.endpointId)
    if (!endpoint) return // removed, and its deliveries with it
    if (endpoint.disabledAt) {
      const now = new Date()
      const entry: WebhookAttempt = {
        at: now.toISOString(),
        durationMs: 0,
        status: null,
        error: 'not sent: the endpoint is disabled',
        response: null,
      }
      await store.updateDelivery(
        delivery.id,
        {
          status: 'failed',
          nextAttemptAt: null,
          finishedAt: now,
          lockedBy: null,
          lockedUntil: null,
          log: [...delivery.log, entry].slice(-LOG_SIZE),
        },
        { lockedBy: delivery.lockedBy as string },
      )
      outcomes.inc({ outcome: 'failed' })
      return
    }
    const result = await post({
      url: endpoint.url,
      id: delivery.messageId,
      body: delivery.body,
      secrets: secretsOf(endpoint, new Date()),
      timeoutMs: settings.timeoutMs,
      allowInternal: settings.allowInternal,
      userAgent: settings.userAgent,
      resolve: settings.resolve,
    })
    await settle(delivery, endpoint, result, log)
  }

  /**
   * Fills the free slots with due deliveries; answers how many it started. First every owner up
   * to its share, then whoever has more, as long as `share` places stay free for the others.
   * `paced: false` (an explicit `deliverWebhooks()`) also sends to endpoints that are paused.
   */
  async function fill(log: Logger, paced = true): Promise<number> {
    let startedNow = 0
    for (const fair of [true, false]) {
      for (let misses = 0; misses < 3; ) {
        const free = settings.concurrency - inflight.size - (fair ? 0 : share)
        if (free <= 0) break
        const now = new Date()
        const at = now.getTime()
        const full = new Set<string>()
        for (const [id, n] of busy) if (n >= placesOf(id, at, paced)) full.add(id)
        if (paced) for (const [id, entry] of health) if (entry.until > at) full.add(id)
        const fullOwners = fair
          ? [...busyOwners].filter(([, n]) => n >= share).map(([owner]) => owner)
          : []
        // more than fit, so a few endpoints with a long backlog do not hide the others
        const found = await store.dueDeliveries({
          now,
          limit: free * 4,
          exceptEndpoints: [...full],
          ...(fullOwners.length > 0 && { exceptOwners: fullOwners }),
        })
        if (found.length === 0) break
        const planned = new Map(busy)
        const plannedOwners = new Map(busyOwners)
        const ids: string[] = []
        for (const { id, endpointId, owner } of found) {
          const count = planned.get(endpointId) ?? 0
          if (ids.length >= free || count >= placesOf(endpointId, at, paced)) continue
          if (fair && owner !== undefined) {
            const used = plannedOwners.get(owner) ?? 0
            if (used >= share) continue
            plannedOwners.set(owner, used + 1)
          }
          planned.set(endpointId, count + 1)
          ids.push(id)
        }
        const claimed = await store.claimDeliveries({
          ids,
          lockedBy: randomUUID(),
          now,
          // longer than a try can take; after a crash another instance picks it up then
          until: new Date(now.getTime() + settings.timeoutMs + 60_000),
        })
        if (claimed.length === 0) {
          misses++ // another instance was faster: look again
          continue
        }
        for (const delivery of claimed) {
          const { endpointId, owner } = delivery
          busy.set(endpointId, (busy.get(endpointId) ?? 0) + 1)
          busyOwners.set(owner, (busyOwners.get(owner) ?? 0) + 1)
          const work = send(delivery, log)
            .catch((error: unknown) => {
              // nothing is lost: the lock runs out and the delivery is tried again
              log.error('webhook delivery could not be recorded', {
                delivery: delivery.id,
                err: error,
              })
            })
            .finally(() => {
              inflight.delete(work)
              const left = (busy.get(endpointId) ?? 1) - 1
              if (left > 0) busy.set(endpointId, left)
              else busy.delete(endpointId)
              const ownerLeft = (busyOwners.get(owner) ?? 1) - 1
              if (ownerLeft > 0) busyOwners.set(owner, ownerLeft)
              else busyOwners.delete(owner)
              onFree()
            })
          inflight.add(work)
          startedNow++
        }
      }
    }
    return startedNow
  }

  return {
    fill,
    /** Sends everything that is due and waits for it; answers how many tries were made. */
    async drain(log: Logger): Promise<number> {
      let total = 0
      for (;;) {
        const count = await fill(log, false)
        total += count
        if (count === 0 && inflight.size === 0) return total
        await Promise.allSettled([...inflight])
      }
    },
    async idle(): Promise<void> {
      while (inflight.size > 0) await Promise.allSettled([...inflight])
    },
    set onFree(listener: () => void) {
      onFree = listener
    },
  }
}

export type Engine = ReturnType<typeof createEngine>
