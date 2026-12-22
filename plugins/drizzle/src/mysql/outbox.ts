import { getTableName, type SQL, sql } from 'drizzle-orm'
import { datetime, index, int, json, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core'
import type { OutboxEntry, OutboxStore } from 'temenos'
import { tenantColumn } from '../tenant-column'
import type { DrizzleClient } from './plugin'
import { affected, type Executor, rowsOf, utc } from './rows'

const now = sql`(utc_timestamp(3))`

/**
 * The table that makes events durable (MySQL and MariaDB). Spread it into your schema, generate a
 * migration, and pass it to `drizzle(db, { outbox })`. `emit()` inside `transaction()` stores its
 * event here, in the same transaction as your data. Times are UTC.
 *
 * @example
 * // src/database/schema.ts
 * export const outboxEvents = outboxTable()
 */
export function outboxTable(name = 'outbox_events') {
  return mysqlTable(
    name,
    {
      id: varchar('id', { length: 64 }).primaryKey(),
      name: varchar('name', { length: 255 }).notNull(),
      payload: json('payload').notNull(),
      requestId: varchar('request_id', { length: 255 }),
      userId: varchar('user_id', { length: 255 }),
      /** The tenant the event was emitted in: its listeners run in that tenant (ADR-130). */
      tenantId: varchar('tenant_id', { length: 255 }),
      createdAt: datetime('created_at', { fsp: 3 }).notNull().default(now),
      attempts: int('attempts').notNull().default(0),
      nextAttemptAt: datetime('next_attempt_at', { fsp: 3 }).notNull().default(now),
      lockedUntil: datetime('locked_until', { fsp: 3 }),
      deliveredAt: datetime('delivered_at', { fsp: 3 }),
      failedAt: datetime('failed_at', { fsp: 3 }),
      lastError: text('last_error'),
      done: json('done').notNull().default(sql`(json_array())`),
    },
    (table) => [index(`${name}_due_idx`).on(table.nextAttemptAt)],
  )
}

/** The outbox table's type, whatever its name. */
export type OutboxTable = ReturnType<typeof outboxTable>

const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value)

/** The store `emit()` uses: plain SQL on the outbox table, claims leased with `SKIP LOCKED` (MySQL 8, MariaDB 10.6). */
export function outboxStore(db: DrizzleClient, table: OutboxTable): OutboxStore {
  const t = sql.identifier(getTableName(table))
  const run = (query: SQL, tx?: unknown) => ((tx as Executor | undefined) ?? db).execute(query)
  const list = (values: readonly string[]): SQL =>
    sql.join(
      values.map((v) => sql`${v}`),
      sql`, `,
    )
  const tenants = tenantColumn(getTableName(table), (tx) =>
    run(
      sql`select 1 as found from information_schema.columns
          where table_schema = database() and table_name = ${getTableName(table)} and column_name = 'tenant_id' limit 1`,
      tx,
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
      // MySQL cannot update from a `LIMIT` subquery or return rows, so: lock, update, read, in one transaction
      const tenant = (await tenants()) ? sql`, tenant_id` : sql``
      return db.transaction(async (raw) => {
        const tx = raw as Executor
        const due = rowsOf(
          await tx.execute(sql`
            select id from ${t}
            where delivered_at is null and failed_at is null
              and name in (${list(names)})
              and next_attempt_at <= utc_timestamp(3)
              and (locked_until is null or locked_until < utc_timestamp(3))${idFilter}
            order by next_attempt_at, created_at
            limit ${limit}
            for update skip locked`),
        ).map((row) => String(row.id))
        if (due.length === 0) return []
        await tx.execute(sql`
          update ${t} set attempts = attempts + 1,
            locked_until = date_add(utc_timestamp(3), interval ${Math.round(leaseMs * 1000)} microsecond)
          where id in (${list(due)})`)
        const rows = rowsOf(
          await tx.execute(
            sql`select id, name, payload, request_id, user_id, attempts, done${tenant} from ${t} where id in (${list(due)})`,
          ),
        )
        return rows.map(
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
      })
    },
    async complete(id) {
      await db.execute(
        sql`update ${t} set delivered_at = utc_timestamp(3), locked_until = null, last_error = null where id = ${id}`,
      )
    },
    async retry(id, { done, error, retryAt }) {
      await db.execute(
        sql`update ${t} set done = ${JSON.stringify(done)}, last_error = ${error},
            next_attempt_at = ${utc(retryAt)}, locked_until = null where id = ${id}`,
      )
    },
    async fail(id, { done, error }) {
      await db.execute(
        sql`update ${t} set done = ${JSON.stringify(done)}, last_error = ${error},
            failed_at = utc_timestamp(3), locked_until = null where id = ${id}`,
      )
    },
    async prune({ olderThan, limit }) {
      // read first, then delete by key: a delete that searches would lock every row it passes
      const old = rowsOf(
        await db.execute(
          sql`select id from ${t} where delivered_at < ${utc(olderThan)} limit ${limit}`,
        ),
      ).map((row) => String(row.id))
      if (old.length > 0) await db.execute(sql`delete from ${t} where id in (${list(old)})`)
      return old.length
    },
    deadLetters: {
      async list({ limit }) {
        const tenant = (await tenants()) ? sql`, tenant_id` : sql``
        const result = await db.execute(
          sql`select id, name, payload, request_id, user_id, attempts, done, last_error,
                timestampdiff(microsecond, failed_at, utc_timestamp(3)) as age${tenant}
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
          failedAt: new Date(Date.now() - Number(r.age) / 1000),
        }))
      },
      async count() {
        const result = await db.execute(
          sql`select count(*) as n from ${t} where failed_at is not null`,
        )
        return Number(rowsOf(result)[0]?.n ?? 0)
      },
      async retry(id) {
        const result = await db.execute(
          sql`update ${t} set failed_at = null, attempts = 0, locked_until = null, next_attempt_at = utc_timestamp(3)
              where id = ${id} and failed_at is not null`,
        )
        return affected(result) > 0
      },
      async discard(id) {
        const result = await db.execute(
          sql`delete from ${t} where id = ${id} and failed_at is not null`,
        )
        return affected(result) > 0
      },
    },
    async backlog() {
      const rows = rowsOf(
        await db.execute(
          sql`select count(*) as n, timestampdiff(microsecond, min(created_at), utc_timestamp(3)) as age from ${t} where delivered_at is null and failed_at is null`,
        ),
      )
      const row = rows[0]
      return {
        pending: Number(row?.n ?? 0),
        oldestAt:
          row?.age === null || row?.age === undefined
            ? null
            : new Date(Date.now() - Number(row.age) / 1000),
      }
    },
  }
}
