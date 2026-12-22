import { getTableName, type SQL, sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { OutboxEntry, OutboxStore } from 'temenos'
import type { DrizzleClient } from './plugin'
import { tenantColumn } from './tenant-column'

/**
 * The table that makes events durable. Spread it into your schema, generate a migration, and pass
 * it to `drizzle(db, { outbox })`. `emit()` inside `transaction()` stores its event here, in the
 * same transaction as your data, so an event exists exactly when the data it describes does.
 *
 * @example
 * // src/database/schema.ts
 * export const outboxEvents = outboxTable()
 *
 * // src/app.ts
 * createApp().use(drizzle(db, { outbox: outboxEvents }))
 */
export function outboxTable(name = 'outbox_events') {
  return pgTable(
    name,
    {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      payload: jsonb('payload').notNull(),
      requestId: text('request_id'),
      userId: text('user_id'),
      /** The tenant the event was emitted in: its listeners run in that tenant (ADR-130). */
      tenantId: text('tenant_id'),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
      attempts: integer('attempts').notNull().default(0),
      nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
      lockedUntil: timestamp('locked_until', { withTimezone: true }),
      deliveredAt: timestamp('delivered_at', { withTimezone: true }),
      failedAt: timestamp('failed_at', { withTimezone: true }),
      lastError: text('last_error'),
      done: jsonb('done').notNull().default([]),
    },
    (table) => [
      index(`${name}_due_idx`)
        .on(table.nextAttemptAt)
        .where(sql`${table.deliveredAt} is null and ${table.failedAt} is null`),
    ],
  )
}

/** The outbox table's type, whatever its name. */
export type OutboxTable = ReturnType<typeof outboxTable>

const rowsOf = (result: unknown): Record<string, unknown>[] => {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
}

type Executor = { execute(query: SQL): PromiseLike<unknown> }

/** The store `emit()` uses: plain SQL on the outbox table, claims leased with `SKIP LOCKED`. */
export function outboxStore(db: DrizzleClient, table: OutboxTable): OutboxStore {
  const t = sql.identifier(getTableName(table))
  const run = (query: SQL, tx?: unknown) => ((tx as Executor | undefined) ?? db).execute(query)
  const tenants = tenantColumn(getTableName(table), (tx) =>
    run(
      sql`select 1 as found from information_schema.columns
          where table_name = ${getTableName(table)} and column_name = 'tenant_id'
            and table_schema = any(current_schemas(false)) limit 1`,
      tx,
    ).then((result) => rowsOf(result).length > 0),
  )
  return {
    async write(tx, entry) {
      if (entry.tenantId && (await tenants(tx, true))) {
        await run(
          sql`insert into ${t} (id, name, payload, request_id, user_id, tenant_id)
              values (${entry.id}, ${entry.name}, ${JSON.stringify(entry.payload)}::text::jsonb, ${entry.requestId}, ${entry.userId}, ${entry.tenantId})`,
          tx,
        )
        return
      }
      await run(
        sql`insert into ${t} (id, name, payload, request_id, user_id)
            values (${entry.id}, ${entry.name}, ${JSON.stringify(entry.payload)}::text::jsonb, ${entry.requestId}, ${entry.userId})`,
        tx,
      )
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const nameList = sql.join(
        names.map((n) => sql`${n}`),
        sql`, `,
      )
      const idFilter = ids?.length
        ? sql` and id in (${sql.join(
            ids.map((i) => sql`${i}`),
            sql`, `,
          )})`
        : sql``
      const tenant = (await tenants()) ? sql`, tenant_id` : sql``
      const result = await db.execute(sql`
        update ${t} set attempts = attempts + 1,
          locked_until = clock_timestamp() + make_interval(secs => ${leaseMs / 1000})
        where id in (
          select id from ${t}
          where delivered_at is null and failed_at is null
            and name in (${nameList})
            and next_attempt_at <= clock_timestamp()
            and (locked_until is null or locked_until < clock_timestamp())${idFilter}
          order by next_attempt_at, created_at
          limit ${limit}
          for update skip locked
        )
        returning id, name, payload, request_id, user_id, attempts, done${tenant}`)
      return rowsOf(result).map(
        (r): OutboxEntry => ({
          id: String(r.id),
          name: String(r.name),
          payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: (typeof r.done === 'string' ? JSON.parse(r.done) : r.done) as string[],
        }),
      )
    },
    async complete(id) {
      await db.execute(
        sql`update ${t} set delivered_at = now(), locked_until = null, last_error = null where id = ${id}`,
      )
    },
    async retry(id, { done, error, retryAt }) {
      await db.execute(
        sql`update ${t} set done = ${JSON.stringify(done)}::text::jsonb, last_error = ${error},
            next_attempt_at = ${retryAt.toISOString()}::timestamptz, locked_until = null where id = ${id}`,
      )
    },
    async fail(id, { done, error }) {
      await db.execute(
        sql`update ${t} set done = ${JSON.stringify(done)}::text::jsonb, last_error = ${error},
            failed_at = now(), locked_until = null where id = ${id}`,
      )
    },
    async prune({ olderThan, limit }) {
      const result = await db.execute(
        sql`with old as (
              select id from ${t} where delivered_at < ${olderThan.toISOString()}::timestamptz
              limit ${limit} for update skip locked
            ), gone as (delete from ${t} where id in (select id from old) returning 1)
            select count(*)::int as n from gone`,
      )
      return Number(rowsOf(result)[0]?.n ?? 0)
    },
    deadLetters: {
      async list({ limit }) {
        const tenant = (await tenants()) ? sql`, tenant_id` : sql``
        const result = await db.execute(
          sql`select id, name, payload, request_id, user_id, attempts, done, last_error,
                (extract(epoch from failed_at) * 1000)::float8 as failed_ms${tenant}
              from ${t} where failed_at is not null order by failed_at desc, id limit ${limit}`,
        )
        return rowsOf(result).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: (typeof r.done === 'string' ? JSON.parse(r.done) : r.done) as string[],
          error: String(r.last_error ?? ''),
          failedAt: new Date(Number(r.failed_ms)),
        }))
      },
      async count() {
        const result = await db.execute(
          sql`select count(*)::int as n from ${t} where failed_at is not null`,
        )
        return Number(rowsOf(result)[0]?.n ?? 0)
      },
      async retry(id) {
        const result = await db.execute(
          sql`update ${t} set failed_at = null, attempts = 0, locked_until = null, next_attempt_at = now()
              where id = ${id} and failed_at is not null returning id`,
        )
        return rowsOf(result).length > 0
      },
      async discard(id) {
        const result = await db.execute(
          sql`delete from ${t} where id = ${id} and failed_at is not null returning id`,
        )
        return rowsOf(result).length > 0
      },
    },
    async backlog() {
      const rows = rowsOf(
        await db.execute(
          sql`select count(*)::int as n, (extract(epoch from min(created_at)) * 1000)::float8 as oldest from ${t} where delivered_at is null and failed_at is null`,
        ),
      )
      const row = rows[0]
      return {
        pending: Number(row?.n ?? 0),
        oldestAt: row?.oldest == null ? null : new Date(Number(row.oldest)),
      }
    },
  }
}
