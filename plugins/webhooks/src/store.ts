/** An endpoint as it is stored: `secret` and `previousSecret` are encrypted. */
export interface StoredEndpoint {
  id: string
  /** Whose endpoint it is: the tenant, or what your `owner` functions return. */
  owner: string
  url: string
  description: string | null
  /** The event types it receives; empty means all of them. */
  events: string[]
  secret: string
  /** The secret before the last rotation, still signed with until `previousSecretUntil`. */
  previousSecret: string | null
  previousSecretUntil: Date | null
  disabledAt: Date | null
  disabledReason: string | null
  /** Since when every delivery to it has failed; `null` once one succeeds. */
  failingSince: Date | null
  createdAt: Date
  updatedAt: Date
}

/** Where a delivery stands: waiting for its next try, accepted by the endpoint, or given up on. */
export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed'

/** One try of a delivery, as the log keeps it. */
export interface WebhookAttempt {
  /** When it started, as an ISO time. */
  at: string
  durationMs: number
  /** The endpoint's HTTP status, or `null` when it did not answer. */
  status: number | null
  /** Why it failed, or `null` when it was accepted. */
  error: string | null
  /** The start of the endpoint's answer (at most 1 KB), when it had one. */
  response: string | null
}

/** One event on its way to one endpoint. */
export interface StoredDelivery {
  id: string
  endpointId: string
  owner: string
  /** The `webhook-id` header: the same on every try, so a receiver can ignore a repeat. */
  messageId: string
  eventType: string
  /** The exact JSON text that is signed and sent. */
  body: string
  status: WebhookDeliveryStatus
  /** Tries made so far (since the last `resend`). */
  attempts: number
  /** When it is tried next; `null` once it is delivered or failed. */
  nextAttemptAt: Date | null
  /** Who is sending it now, and until when the others leave it alone. */
  lockedBy: string | null
  lockedUntil: Date | null
  /** The last tries, oldest first. */
  log: WebhookAttempt[]
  createdAt: Date
  finishedAt: Date | null
}

/** Which deliveries `listDeliveries` answers, newest first. */
export interface DeliveryFilter {
  owner: string
  endpointId?: string | undefined
  status?: WebhookDeliveryStatus | undefined
  eventType?: string | undefined
  limit: number
  offset: number
}

/**
 * Where endpoints and deliveries are kept. `drizzleWebhookStore` (Postgres, MySQL, SQLite) and
 * `memoryWebhookStore` are ready-made; implement this for another database. Every method that
 * writes joins the open `transaction()` when the database client does.
 */
export interface WebhookStore {
  insertEndpoint(endpoint: StoredEndpoint): Promise<void>
  getEndpoint(id: string): Promise<StoredEndpoint | undefined>
  /** The owner's endpoints, oldest first. */
  listEndpoints(owner: string): Promise<StoredEndpoint[]>
  /**
   * Changes an endpoint; answers whether a row changed. With `onlyEnabled`, one that is disabled
   * already is left alone, so two instances that disable it at once do it one time.
   */
  updateEndpoint(
    id: string,
    patch: Partial<StoredEndpoint>,
    options?: { onlyEnabled?: boolean },
  ): Promise<boolean>
  /** Removes the endpoint and its deliveries. */
  deleteEndpoint(id: string): Promise<void>
  /** Adds deliveries; one whose `id` exists already is skipped. */
  insertDeliveries(deliveries: readonly StoredDelivery[]): Promise<void>
  getDelivery(id: string): Promise<StoredDelivery | undefined>
  listDeliveries(filter: DeliveryFilter): Promise<{ rows: StoredDelivery[]; total: number }>
  /**
   * Pending deliveries whose `nextAttemptAt` has come and that nobody has locked, longest due
   * first, without those of `exceptEndpoints` and of the owners in `exceptOwners`. Answer each
   * one's `owner` too: an owner then gets a fair share of the sender next to the others.
   */
  dueDeliveries(query: {
    now: Date
    limit: number
    exceptEndpoints: readonly string[]
    exceptOwners?: readonly string[]
  }): Promise<{ id: string; endpointId: string; owner?: string }[]>
  /**
   * Locks those of `ids` that are still due and unlocked, and answers the ones this call got. Two
   * instances that ask for the same delivery must not both get it.
   */
  claimDeliveries(claim: {
    ids: readonly string[]
    lockedBy: string
    now: Date
    until: Date
  }): Promise<StoredDelivery[]>
  /** Changes a delivery; with `lockedBy`, only while that lock holds. Answers whether it changed. */
  updateDelivery(
    id: string,
    patch: Partial<StoredDelivery>,
    options?: { lockedBy?: string },
  ): Promise<boolean>
  /** Deletes finished deliveries created before `before`; answers how many, when it can tell. */
  deleteFinishedDeliveries(before: Date): Promise<number>
}

const due = (d: StoredDelivery, now: Date) =>
  d.status === 'pending' &&
  d.nextAttemptAt !== null &&
  d.nextAttemptAt <= now &&
  (d.lockedUntil === null || d.lockedUntil <= now)

/** A store that lives in this process and is lost with it: for tests and trying things out. */
export function memoryWebhookStore(): WebhookStore {
  const endpoints = new Map<string, StoredEndpoint>()
  const deliveries = new Map<string, StoredDelivery>()
  return {
    async insertEndpoint(endpoint) {
      endpoints.set(endpoint.id, structuredClone(endpoint))
    },
    async getEndpoint(id) {
      return structuredClone(endpoints.get(id))
    },
    async listEndpoints(owner) {
      return structuredClone(
        [...endpoints.values()]
          .filter((e) => e.owner === owner)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
      )
    },
    async updateEndpoint(id, patch, options) {
      const found = endpoints.get(id)
      if (!found || (options?.onlyEnabled && found.disabledAt)) return false
      Object.assign(found, structuredClone(patch))
      return true
    },
    async deleteEndpoint(id) {
      endpoints.delete(id)
      for (const d of deliveries.values()) if (d.endpointId === id) deliveries.delete(d.id)
    },
    async insertDeliveries(rows) {
      for (const row of rows) {
        if (!deliveries.has(row.id)) deliveries.set(row.id, structuredClone(row))
      }
    },
    async getDelivery(id) {
      return structuredClone(deliveries.get(id))
    },
    async listDeliveries({ owner, endpointId, status, eventType, limit, offset }) {
      const found = [...deliveries.values()]
        .filter(
          (d) =>
            d.owner === owner &&
            (endpointId === undefined || d.endpointId === endpointId) &&
            (status === undefined || d.status === status) &&
            (eventType === undefined || d.eventType === eventType),
        )
        .reverse()
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      return {
        rows: structuredClone(found.slice(offset, offset + limit)),
        total: found.length,
      }
    },
    async dueDeliveries({ now, limit, exceptEndpoints, exceptOwners = [] }) {
      return [...deliveries.values()]
        .filter(
          (d) =>
            due(d, now) &&
            !exceptEndpoints.includes(d.endpointId) &&
            !exceptOwners.includes(d.owner),
        )
        .sort((a, b) => Number(a.nextAttemptAt) - Number(b.nextAttemptAt))
        .slice(0, limit)
        .map(({ id, endpointId, owner }) => ({ id, endpointId, owner }))
    },
    async claimDeliveries({ ids, lockedBy, now, until }) {
      const got: StoredDelivery[] = []
      for (const id of ids) {
        const found = deliveries.get(id)
        if (!found || !due(found, now)) continue
        Object.assign(found, { lockedBy, lockedUntil: until })
        got.push(structuredClone(found))
      }
      return got
    },
    async updateDelivery(id, patch, options) {
      const found = deliveries.get(id)
      if (!found || (options?.lockedBy !== undefined && found.lockedBy !== options.lockedBy))
        return false
      Object.assign(found, structuredClone(patch))
      return true
    },
    async deleteFinishedDeliveries(before) {
      let count = 0
      for (const d of deliveries.values()) {
        if (d.status === 'pending' || d.createdAt >= before) continue
        deliveries.delete(d.id)
        count++
      }
      return count
    },
  }
}
