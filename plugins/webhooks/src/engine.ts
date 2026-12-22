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

/** Takes due deliveries from the store and sends them, a few at a time per endpoint. */
export function createEngine(settings: EngineSettings) {
  const { store } = settings
  const inflight = new Set<Promise<void>>()
  /** Deliveries being sent now, by endpoint: a slow endpoint cannot take every slot. */
  const busy = new Map<string, number>()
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
      if (endpoint.failingSince) await store.updateEndpoint(endpoint.id, { failingSince: null })
      outcomes.inc({ outcome: 'delivered' })
      return
    }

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

  /** Fills the free slots with due deliveries; answers how many it started. */
  async function fill(log: Logger): Promise<number> {
    let startedNow = 0
    for (let misses = 0; misses < 3; ) {
      const free = settings.concurrency - inflight.size
      if (free <= 0) break
      const full = [...busy].filter(([, n]) => n >= settings.perEndpoint).map(([id]) => id)
      const now = new Date()
      // more than fit, so a few endpoints with a long backlog do not hide the others
      const found = await store.dueDeliveries({
        now,
        limit: free * 4,
        exceptEndpoints: full,
      })
      if (found.length === 0) break
      const planned = new Map(busy)
      const ids: string[] = []
      for (const { id, endpointId } of found) {
        const count = planned.get(endpointId) ?? 0
        if (ids.length >= free || count >= settings.perEndpoint) continue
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
        const { endpointId } = delivery
        busy.set(endpointId, (busy.get(endpointId) ?? 0) + 1)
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
            onFree()
          })
        inflight.add(work)
        startedNow++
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
        const count = await fill(log)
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
