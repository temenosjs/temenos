import { getTableName, type SQL, sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { OutboxEntry, OutboxStore } from 'temenos'
import { tenantColumn } from '../tenant-column'
import { type Executor, NOW_MS, rowsOf } from './rows'

const now = sql.raw(`(${NOW_MS})`)

/**
 * The table that makes events durable (SQLite). Spread it into your schema, generate a migration,
 * and pass it to `drizzle(db, { outbox })`. `emit()` inside `transaction()` stores its event here,
 * in the same transaction as your data. Times are milliseconds since the epoch.
 *
 * @example
 * // src/database/schema.ts
 * export const outboxEvents = outboxTable()
 */
export function outboxTable(name = 'outbox_events') {
  return sqliteTable(
    name,
    {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      payload: text('payload').notNull(),
      requestId: text('request_id'),
      userId: text('user_id'),
      /** The tenant the event was emitted in: its listeners run in that tenant (ADR-130). */
      tenantId: text('tenant_id'),
      createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
      attempts: integer('attempts').notNull().default(0),
      nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp_ms' }).notNull().default(now),
      lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
      deliveredAt: integer('delivered_at', { mode: 'timestamp_ms' }),
      failedAt: integer('failed_at', { mode: 'timestamp_ms' }),
      lastError: text('last_error'),
      done: text('done').notNull().default('[]'),
    },
    (table) => [index(`${name}_due_idx`).on(table.nextAttemptAt)],
  )
}

/** The outbox table's type, whatever its name. */
export type OutboxTable = ReturnType<typeof outboxTable>

const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value)

/** The store `emit()` uses: plain SQL on the outbox table; one `UPDATE … RETURNING` claims a batch. */
export function outboxStore(db: Executor, table: OutboxTable): OutboxStore {
  const t = sql.identifier(getTableName(table))
  const clock = sql.raw(NOW_MS)
  const run = (query: SQL, tx?: unknown) => ((tx as Executor | undefined) ?? db).run(query)
  const list = (values: readonly string[]): SQL =>
    sql.join(
      values.map((v) => sql`${v}`),
      sql`, `,
    )
  const tenants = tenantColumn(getTableName(table), (tx) =>
    Promise.resolve(
      ((tx as Executor | undefined) ?? db).all(
        sql`select 1 as found from pragma_table_info(${getTableName(table)}) where name = 'tenant_id'`,
      ),
    ).then((result) => rowsOf(result).length > 0),
  )
  return {
    async write(tx, entry) {
      if (entry.tenantId && (await tenants(tx, true))) {
        await run(
          sql`insert into ${t} (id, name, payload, request_id, user_id, tenant_id)
              values (${entry.id}, ${entry.name}, ${JSON.stringify(entry.payload)}, ${entry.requestId}, ${entry.userId}, ${entry.tenantId})`,
          tx,
        )
        return
      }
      await run(
        sql`insert into ${t} (id, name, payload, request_id, user_id)
            values (${entry.id}, ${entry.name}, ${JSON.stringify(entry.payload)}, ${entry.requestId}, ${entry.userId})`,
        tx,
      )
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const idFilter = ids?.length ? sql` and id in (${list(ids)})` : sql``
      // SQLite has one writer at a time, so no row locks are needed: the statement is atomic
      const tenant = (await tenants()) ? sql`, tenant_id` : sql``
      const result = await db.all(sql`
        update ${t} set attempts = attempts + 1, locked_until = ${clock} + ${Math.round(leaseMs)}
        where id in (
          select id from ${t}
          where delivered_at is null and failed_at is null
            and name in (${list(names)})
            and next_attempt_at <= ${clock}
            and (locked_until is null or locked_until < ${clock})${idFilter}
          order by next_attempt_at, created_at
          limit ${limit}
        )
        returning id, name, payload, request_id, user_id, attempts, done${tenant}`)
      return rowsOf(result).map(
        (r): OutboxEntry => ({
          id: String(r.id),
          name: String(r.name),
          payload: parse(r.payload),
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: parse(r.done) as string[],
        }),
      )
    },
    async complete(id) {
      await db.run(
        sql`update ${t} set delivered_at = ${clock}, locked_until = null, last_error = null where id = ${id}`,
      )
    },
    async retry(id, { done, error, retryAt }) {
      await db.run(
        sql`update ${t} set done = ${JSON.stringify(done)}, last_error = ${error},
            next_attempt_at = ${retryAt.getTime()}, locked_until = null where id = ${id}`,
      )
    },
    async fail(id, { done, error }) {
      await db.run(
        sql`update ${t} set done = ${JSON.stringify(done)}, last_error = ${error},
            failed_at = ${clock}, locked_until = null where id = ${id}`,
      )
    },
    async prune({ olderThan, limit }) {
      const rows = await db.all(
        sql`delete from ${t} where id in (
              select id from ${t} where delivered_at < ${olderThan.getTime()} limit ${limit}
            ) returning 1`,
      )
      return rowsOf(rows).length
    },
    deadLetters: {
      async list({ limit }) {
        const tenant = (await tenants()) ? sql`, tenant_id` : sql``
        const result = await db.all(
          sql`select id, name, payload, request_id, user_id, attempts, done, last_error, failed_at${tenant}
              from ${t} where failed_at is not null order by failed_at desc, id limit ${limit}`,
        )
        return rowsOf(result).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          payload: parse(r.payload),
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: parse(r.done) as string[],
          error: String(r.last_error ?? ''),
          failedAt: new Date(Number(r.failed_at)),
        }))
      },
      async count() {
        const result = await db.all(sql`select count(*) as n from ${t} where failed_at is not null`)
        return Number(rowsOf(result)[0]?.n ?? 0)
      },
      async retry(id) {
        const result = await db.all(
          sql`update ${t} set failed_at = null, attempts = 0, locked_until = null, next_attempt_at = ${clock}
              where id = ${id} and failed_at is not null returning id`,
        )
        return rowsOf(result).length > 0
      },
      async discard(id) {
        const result = await db.all(
          sql`delete from ${t} where id = ${id} and failed_at is not null returning id`,
        )
        return rowsOf(result).length > 0
      },
    },
    async backlog() {
      const rows = rowsOf(
        await db.all(
          sql`select count(*) as n, min(created_at) as oldest from ${t} where delivered_at is null and failed_at is null`,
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
