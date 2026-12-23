import {
  and,
  asc,
  type Column,
  count,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  type Table,
} from 'drizzle-orm'
import type { StoredDelivery, StoredEndpoint, WebhookStore } from '../store'

type Row = Record<string, unknown>
type Columns<Keys extends string> = Table & Record<Keys, Column>
export type EndpointColumns = Columns<keyof StoredEndpoint>
export type DeliveryColumns = Columns<keyof StoredDelivery>

/** The query builder calls the store makes; the same on every dialect. */
interface Client {
  // biome-ignore lint/suspicious/noExplicitAny: the builders differ per dialect and are only chained here
  select(fields?: Record<string, unknown>): any
  // biome-ignore lint/suspicious/noExplicitAny: as above
  insert(table: Table): any
  // biome-ignore lint/suspicious/noExplicitAny: as above
  update(table: Table): any
  // biome-ignore lint/suspicious/noExplicitAny: as above
  delete(table: Table): any
}

/** What differs per dialect. */
export interface Dialect {
  /** Inserts rows, leaving out those whose primary key exists. */
  insertNew(client: Client, table: Table, rows: Row[]): PromiseLike<unknown>
  /** How many rows an update or delete matched. */
  affected(query: unknown, table: Table): Promise<number>
}

/** Postgres and SQLite: `returning()` tells which rows a write touched. */
export const returning: Dialect = {
  insertNew: (client, table, rows) => client.insert(table).values(rows).onConflictDoNothing(),
  async affected(query, table) {
    const { id } = table as unknown as { id: Column }
    const rows = await (
      query as { returning(fields: Record<string, Column>): PromiseLike<unknown[]> }
    ).returning({ id })
    return rows.length
  },
}

/** MySQL: `INSERT IGNORE`, and the count the driver reports. */
export const mysql: Dialect = {
  insertNew: (client, table, rows) => client.insert(table).ignore().values(rows),
  async affected(query) {
    const result = await (query as PromiseLike<unknown>)
    const header = Array.isArray(result) ? result[0] : result
    return Number((header as { affectedRows?: unknown } | null)?.affectedRows ?? 0)
  },
}

/** The store over a Drizzle client. `db` wrapped by `database()` joins the open transaction. */
export function createStore(
  db: unknown,
  endpoints: EndpointColumns,
  deliveries: DeliveryColumns,
  dialect: Dialect,
): WebhookStore {
  const client = db as Client
  const e = endpoints
  const d = deliveries
  const isDue = (now: Date): SQL | undefined =>
    and(
      eq(d.status, 'pending'),
      lte(d.nextAttemptAt, now),
      or(isNull(d.lockedUntil), lte(d.lockedUntil, now)),
    )
  return {
    async insertEndpoint(endpoint) {
      await client.insert(e).values(endpoint)
    },
    async getEndpoint(id) {
      const rows = (await client.select().from(e).where(eq(e.id, id)).limit(1)) as StoredEndpoint[]
      return rows[0]
    },
    async listEndpoints(owner) {
      return (await client
        .select()
        .from(e)
        .where(eq(e.owner, owner))
        .orderBy(asc(e.createdAt), asc(e.id))) as StoredEndpoint[]
    },
    async updateEndpoint(id, patch, options) {
      const where = options?.onlyEnabled ? and(eq(e.id, id), isNull(e.disabledAt)) : eq(e.id, id)
      return (await dialect.affected(client.update(e).set(patch).where(where), e)) > 0
    },
    async deleteEndpoint(id) {
      await client.delete(d).where(eq(d.endpointId, id))
      await client.delete(e).where(eq(e.id, id))
    },
    async insertDeliveries(rows) {
      if (rows.length > 0) await dialect.insertNew(client, d, rows as unknown as Row[])
    },
    async getDelivery(id) {
      const rows = (await client.select().from(d).where(eq(d.id, id)).limit(1)) as StoredDelivery[]
      return rows[0]
    },
    async listDeliveries({ owner, endpointId, status, eventType, limit, offset }) {
      const where = and(
        eq(d.owner, owner),
        endpointId === undefined ? undefined : eq(d.endpointId, endpointId),
        status === undefined ? undefined : eq(d.status, status),
        eventType === undefined ? undefined : eq(d.eventType, eventType),
      )
      const rows = (await client
        .select()
        .from(d)
        .where(where)
        .orderBy(desc(d.createdAt), desc(d.id))
        .limit(limit)
        .offset(offset)) as StoredDelivery[]
      const [counted] = (await client.select({ total: count() }).from(d).where(where)) as {
        total: number
      }[]
      return { rows, total: Number(counted?.total ?? 0) }
    },
    async dueDeliveries({ now, limit, exceptEndpoints, exceptOwners = [] }) {
      return (await client
        .select({ id: d.id, endpointId: d.endpointId, owner: d.owner })
        .from(d)
        .where(
          and(
            isDue(now),
            exceptEndpoints.length > 0 ? notInArray(d.endpointId, [...exceptEndpoints]) : undefined,
            exceptOwners.length > 0 ? notInArray(d.owner, [...exceptOwners]) : undefined,
          ),
        )
        .orderBy(asc(d.nextAttemptAt))
        .limit(limit)) as { id: string; endpointId: string; owner: string }[]
    },
    async claimDeliveries({ ids, lockedBy, now, until }) {
      if (ids.length === 0) return []
      // the update checks again that each row is due: of two instances, one gets it
      await client
        .update(d)
        .set({ lockedBy, lockedUntil: until })
        .where(and(inArray(d.id, [...ids]), isDue(now)))
      return (await client
        .select()
        .from(d)
        .where(and(inArray(d.id, [...ids]), eq(d.lockedBy, lockedBy)))) as StoredDelivery[]
    },
    async updateDelivery(id, patch, options) {
      const where =
        options?.lockedBy === undefined
          ? eq(d.id, id)
          : and(eq(d.id, id), eq(d.lockedBy, options.lockedBy))
      return (await dialect.affected(client.update(d).set(patch).where(where), d)) > 0
    },
    async deleteFinishedDeliveries(before) {
      return dialect.affected(
        client.delete(d).where(and(ne(d.status, 'pending'), lt(d.createdAt, before))),
        d,
      )
    },
  }
}
