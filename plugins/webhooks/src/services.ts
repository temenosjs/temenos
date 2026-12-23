import { randomBytes } from 'node:crypto'
import { currentTenant, type Duration, errors, provider } from 'temenos'
import { encrypt } from 'temenos/crypto'
import { AddressNotAllowed, checkUrl, resolveTarget } from './address'
import { toMs } from './duration'
import { newDelivery } from './engine'
import { Webhooks } from './runtime'
import { newSecret } from './sign'
import type { StoredDelivery, StoredEndpoint, WebhookAttempt, WebhookDeliveryStatus } from './store'

/** The errors of the webhook services and routes. */
export const WebhookError = errors({
  WEBHOOK_ENDPOINT_NOT_FOUND: [404, 'This webhook endpoint does not exist'],
  WEBHOOK_DELIVERY_NOT_FOUND: [404, 'This webhook delivery does not exist'],
  WEBHOOK_URL_NOT_ALLOWED: [400, 'This URL cannot receive webhooks'],
  WEBHOOK_EVENT_UNKNOWN: [400, 'There is no such event type'],
  WEBHOOK_ENDPOINT_LIMIT: [409, 'You have the maximum number of webhook endpoints'],
  WEBHOOK_ENDPOINT_DISABLED: [409, 'This webhook endpoint is disabled'],
  WEBHOOK_DELIVERY_PENDING: [409, 'This delivery is still being tried'],
})

/** Where a customer receives events. The signing secret is never in it. */
export interface WebhookEndpoint {
  id: string
  owner: string
  url: string
  description: string | null
  /** The event types it receives; empty means all of them. */
  events: string[]
  enabled: boolean
  /** Why it was switched off, when it was. */
  disabledReason: string | null
  /** Since when every delivery has failed, or `null` when the last one worked. */
  failingSince: Date | null
  createdAt: Date
  updatedAt: Date
}

/** One event on its way to one endpoint, with the log of its tries. */
export interface WebhookDelivery {
  id: string
  endpointId: string
  /** The `webhook-id` header the endpoint receives. */
  messageId: string
  eventType: string
  /** The JSON that is sent: `{ type, timestamp, data }`. */
  payload: { type: string; timestamp: string; data: unknown }
  status: WebhookDeliveryStatus
  attempts: number
  nextAttemptAt: Date | null
  /** The last tries, oldest first. */
  log: WebhookAttempt[]
  createdAt: Date
  finishedAt: Date | null
}

/** Whose endpoints a call is about. */
export interface OwnerOptions {
  /** Default: the current tenant. Every call sees only this owner's endpoints and deliveries. */
  owner?: string
}

const view = (e: StoredEndpoint): WebhookEndpoint => ({
  id: e.id,
  owner: e.owner,
  url: e.url,
  description: e.description,
  events: e.events,
  enabled: e.disabledAt === null,
  disabledReason: e.disabledReason,
  failingSince: e.failingSince,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
})

const deliveryView = (d: StoredDelivery): WebhookDelivery => ({
  id: d.id,
  endpointId: d.endpointId,
  messageId: d.messageId,
  eventType: d.eventType,
  payload: JSON.parse(d.body) as WebhookDelivery['payload'],
  status: d.status,
  attempts: d.attempts,
  nextAttemptAt: d.nextAttemptAt,
  log: d.log,
  createdAt: d.createdAt,
  finishedAt: d.finishedAt,
})

function ownerOf(options: OwnerOptions | undefined): string {
  const owner = options?.owner ?? currentTenant()
  if (!owner)
    throw new Error(
      'webhooks: whose endpoint is it? There is no current tenant, so pass { owner }, for example the id of the user.',
    )
  return owner
}

async function find(id: string, options: OwnerOptions | undefined): Promise<StoredEndpoint> {
  const owner = ownerOf(options)
  const endpoint = await provider(Webhooks).store.getEndpoint(id)
  // someone else's endpoint answers as if it did not exist
  if (!endpoint || endpoint.owner !== owner) throw WebhookError.WEBHOOK_ENDPOINT_NOT_FOUND()
  return endpoint
}

/** Refuses a URL that can never be delivered to, when it is entered rather than when it fails. */
async function allowedUrl(text: string): Promise<string> {
  const { allowInternal } = provider(Webhooks)
  try {
    const url = checkUrl(text, allowInternal)
    await resolveTarget(url, allowInternal)
    return url.href
  } catch (error) {
    if (error instanceof AddressNotAllowed && !error.byName)
      throw WebhookError.WEBHOOK_URL_NOT_ALLOWED(
        `This URL cannot receive webhooks: ${error.message}`,
      )
    // a name with no public address (yet) is let in, whether it resolves or not: every delivery
    // checks again and refuses it then, and the answer here does not tell which names exist inside
    return new URL(text).href
  }
}

function knownEvents(names: readonly string[]): string[] {
  const known = provider(Webhooks).events
  for (const name of names) {
    if (!known.some((e) => e.name === name))
      throw WebhookError.WEBHOOK_EVENT_UNKNOWN(`There is no event type '${name}'`)
  }
  return [...new Set(names)]
}

/** What `webhookEndpoints.create()` takes. */
export interface NewWebhookEndpoint extends OwnerOptions {
  /** An `https://` address on the public internet. */
  url: string
  /** The event types it receives. Default: all, those added later too. */
  events?: readonly string[]
  description?: string | null
}

/** What `webhookEndpoints.update()` can change. */
export interface WebhookEndpointChanges {
  url?: string
  /** Empty means all event types. */
  events?: readonly string[]
  description?: string | null
  /** `false` stops deliveries; `true` starts them again, also after it was switched off for failing. */
  enabled?: boolean
}

/**
 * Your customers' endpoints: create, change and remove them, and rotate their signing secrets.
 * `webhookRoutes()` serves the same over HTTP. Works for the current tenant unless told `owner`.
 */
export const webhookEndpoints = {
  /**
   * Adds an endpoint. The answer carries its signing `secret`, which the customer needs to verify
   * deliveries: show it now, it is stored encrypted and no other call returns it.
   *
   * @example
   * const { id, secret } = await webhookEndpoints.create({
   *   url: 'https://example.com/hooks',
   *   events: ['loan.created'],
   * })
   */
  async create(input: NewWebhookEndpoint): Promise<WebhookEndpoint & { secret: string }> {
    const { store, maxEndpoints } = provider(Webhooks)
    const owner = ownerOf(input)
    const events = knownEvents(input.events ?? [])
    const url = await allowedUrl(input.url)
    if ((await store.listEndpoints(owner)).length >= maxEndpoints)
      throw WebhookError.WEBHOOK_ENDPOINT_LIMIT(
        `You have the maximum number of webhook endpoints (${maxEndpoints})`,
      )
    const secret = newSecret()
    const now = new Date()
    const endpoint: StoredEndpoint = {
      id: `whe_${randomBytes(16).toString('hex')}`,
      owner,
      url,
      description: input.description ?? null,
      events,
      secret: encrypt(secret),
      previousSecret: null,
      previousSecretUntil: null,
      disabledAt: null,
      disabledReason: null,
      failingSince: null,
      createdAt: now,
      updatedAt: now,
    }
    await store.insertEndpoint(endpoint)
    return { ...view(endpoint), secret }
  },

  /** The owner's endpoints, oldest first. */
  async list(options?: OwnerOptions): Promise<WebhookEndpoint[]> {
    return (await provider(Webhooks).store.listEndpoints(ownerOf(options))).map(view)
  },

  /** One endpoint; `404 WEBHOOK_ENDPOINT_NOT_FOUND` when it is not this owner's. */
  async get(id: string, options?: OwnerOptions): Promise<WebhookEndpoint> {
    return view(await find(id, options))
  },

  /** Changes the address, the event types or the description, or switches the endpoint on or off. */
  async update(
    id: string,
    changes: WebhookEndpointChanges,
    options?: OwnerOptions,
  ): Promise<WebhookEndpoint> {
    const endpoint = await find(id, options)
    const patch: Partial<StoredEndpoint> = { updatedAt: new Date() }
    if (changes.url !== undefined) {
      patch.url = await allowedUrl(changes.url)
      patch.failingSince = null // a new address starts with a clean record
    }
    if (changes.events !== undefined) patch.events = knownEvents(changes.events)
    if (changes.description !== undefined) patch.description = changes.description
    if (changes.enabled === true)
      Object.assign(patch, { disabledAt: null, disabledReason: null, failingSince: null })
    if (changes.enabled === false && !endpoint.disabledAt)
      Object.assign(patch, { disabledAt: new Date(), disabledReason: 'switched off' })
    await provider(Webhooks).store.updateEndpoint(id, patch)
    return view({ ...endpoint, ...patch })
  },

  /** Removes an endpoint and its delivery log. */
  async remove(id: string, options?: OwnerOptions): Promise<void> {
    await find(id, options)
    await provider(Webhooks).store.deleteEndpoint(id)
  },

  /**
   * Gives the endpoint a new secret and returns it. For `keepOldFor` (default `'24h'`) deliveries
   * are signed with both, so the customer can change theirs without missing any. After a leak pass
   * `keepOldFor: 0`.
   */
  async rotateSecret(
    id: string,
    options?: OwnerOptions & { keepOldFor?: Duration },
  ): Promise<{ secret: string }> {
    const endpoint = await find(id, options)
    const keep = toMs(options?.keepOldFor ?? '24h', 'keepOldFor')
    const secret = newSecret()
    const now = new Date()
    await provider(Webhooks).store.updateEndpoint(id, {
      secret: encrypt(secret),
      previousSecret: keep > 0 ? endpoint.secret : null,
      previousSecretUntil: keep > 0 ? new Date(now.getTime() + keep) : null,
      updatedAt: now,
    })
    return { secret }
  },

  /**
   * Sends the endpoint a `webhook.test` event, so the customer can see that theirs works. Answers
   * the delivery; read it again with `webhookDeliveries.get()` to see how it went.
   */
  async test(id: string, options?: OwnerOptions): Promise<WebhookDelivery> {
    const endpoint = await find(id, options)
    if (endpoint.disabledAt) throw WebhookError.WEBHOOK_ENDPOINT_DISABLED()
    const { store, wake } = provider(Webhooks)
    const delivery = newDelivery(endpoint, {
      id: `msg_${randomBytes(16).toString('hex')}`,
      type: 'webhook.test',
      data: { endpointId: id },
      at: new Date(),
    })
    await store.insertDeliveries([delivery])
    wake()
    return deliveryView(delivery)
  },

  /** The event types an endpoint can receive, with the JSON schema of each one's data. */
  eventTypes(): { name: string; description: string | null; schema: unknown }[] {
    return provider(Webhooks).events.map((e) => ({
      name: e.name,
      description: e.description ?? null,
      // with `data` the event's own schema is not what is sent
      schema: e.data ? null : e.event.schema,
    }))
  },
}

/** Which deliveries `webhookDeliveries.list()` answers. */
export interface WebhookDeliveryQuery extends OwnerOptions {
  endpointId?: string
  status?: WebhookDeliveryStatus
  eventType?: string
  /** From 1. Default 1. */
  page?: number
  /** From 1 to 100. Default 20. */
  limit?: number
}

/** The delivery log: what was sent, what came back, and sending it again. */
export const webhookDeliveries = {
  /** The owner's deliveries, newest first, in the shape of `paginated()`. */
  async list(query: WebhookDeliveryQuery = {}): Promise<{
    data: WebhookDelivery[]
    meta: { page: number; limit: number; total: number; totalPages: number }
  }> {
    const page = Math.max(1, Math.floor(query.page ?? 1))
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 20)))
    const { rows, total } = await provider(Webhooks).store.listDeliveries({
      owner: ownerOf(query),
      endpointId: query.endpointId,
      status: query.status,
      eventType: query.eventType,
      limit,
      offset: (page - 1) * limit,
    })
    return {
      data: rows.map(deliveryView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    }
  },

  /** One delivery; `404 WEBHOOK_DELIVERY_NOT_FOUND` when it is not this owner's. */
  async get(id: string, options?: OwnerOptions): Promise<WebhookDelivery> {
    const owner = ownerOf(options)
    const delivery = await provider(Webhooks).store.getDelivery(id)
    if (!delivery || delivery.owner !== owner) throw WebhookError.WEBHOOK_DELIVERY_NOT_FOUND()
    return deliveryView(delivery)
  },

  /**
   * Sends a finished delivery again, with the same `webhook-id` and body and a full set of
   * retries. `409` while it is still being tried or its endpoint is disabled.
   */
  async resend(id: string, options?: OwnerOptions): Promise<WebhookDelivery> {
    const delivery = await webhookDeliveries.get(id, options)
    if (delivery.status === 'pending') throw WebhookError.WEBHOOK_DELIVERY_PENDING()
    const endpoint = await find(delivery.endpointId, options)
    if (endpoint.disabledAt) throw WebhookError.WEBHOOK_ENDPOINT_DISABLED()
    const { store, wake } = provider(Webhooks)
    const patch = {
      status: 'pending' as const,
      attempts: 0,
      nextAttemptAt: new Date(),
      finishedAt: null,
    }
    await store.updateDelivery(id, patch)
    wake()
    return { ...delivery, ...patch }
  },
}

/**
 * Sends every delivery that is due now and waits for the answers; returns how many tries it made.
 * In tests nothing is sent by itself, so call this after `t.events.flush()`. Elsewhere use it when
 * your own schedule should do the sending (`webhooks({ deliver: false })`).
 */
export function deliverWebhooks(): Promise<number> {
  return provider(Webhooks).drain()
}
