import { getTableName, type SQL, sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { SagaStore } from 'temenos'
import type { DrizzleClient } from './plugin'
import { decodeSaga, encodeSaga, FINISHED } from './saga-data'

/**
 * The table where sagas keep their state (`defineSaga`), so a saga carries on after a crash or a
 * restart, on any instance. Spread it into your schema, generate a migration, and pass it to
 * `drizzle(db, { sagas })`. Each step's progress is written in the step's own transaction.
 *
 * @example
 * // src/database/schema.ts
 * export const sagaRuns = sagaTable()
 *
 * // src/app.ts
 * createApp().use(drizzle(db, { outbox: outboxEvents, sagas: sagaRuns }))
 */
export function sagaTable(name = 'saga_runs') {
  return pgTable(
    name,
    {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      status: text('status').notNull(),
      version: integer('version').notNull(),
      wakeAt: timestamp('wake_at', { withTimezone: true }),
      data: jsonb('data').notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
      index(`${name}_wake_idx`).on(table.wakeAt),
      index(`${name}_name_idx`).on(table.name, table.createdAt),
    ],
  )
}

/** The saga table's type, whatever its name. */
export type SagaTable = ReturnType<typeof sagaTable>

type Executor = { execute(query: SQL): PromiseLike<unknown> }

const rowsOf = (result: unknown): Record<string, unknown>[] => {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
}

const at = (date: Date | null) => (date ? date.toISOString() : null)

/** The store sagas use: the record kept whole as JSON, its version checked on every update. */
export function sagaStore(db: DrizzleClient, table: SagaTable): SagaStore {
  const t = sql.identifier(getTableName(table))
  const run = (tx: unknown, query: SQL) => ((tx as Executor | undefined) ?? db).execute(query)
  const finished = sql.join(
    FINISHED.map((s) => sql`${s}`),
    sql`, `,
  )
  return {
    async insert(tx, record) {
      const result = await run(
        tx,
        sql`insert into ${t} (id, name, status, version, wake_at, data, created_at, updated_at)
            values (${record.id}, ${record.name}, ${record.status}, ${record.version},
              ${at(record.wakeAt)}::timestamptz, ${encodeSaga(record)}::text::jsonb,
              ${at(record.createdAt)}::timestamptz, ${at(record.updatedAt)}::timestamptz)
            on conflict (id) do nothing returning id`,
      )
      return rowsOf(result).length > 0
    },
    async get(id) {
      const rows = rowsOf(await db.execute(sql`select data from ${t} where id = ${id}`))
      return rows[0] ? decodeSaga(rows[0].data) : undefined
    },
    async update(tx, record, expected) {
      const result = await run(
        tx,
        sql`update ${t} set status = ${record.status}, version = ${record.version},
              wake_at = ${at(record.wakeAt)}::timestamptz, data = ${encodeSaga(record)}::text::jsonb,
              updated_at = ${at(record.updatedAt)}::timestamptz
            where id = ${record.id} and version = ${expected} returning id`,
      )
      return rowsOf(result).length > 0
    },
    async due({ now, limit }) {
      const rows = rowsOf(
        await db.execute(
          sql`select data from ${t} where status not in (${finished})
                and wake_at <= ${now.toISOString()}::timestamptz order by wake_at limit ${limit}`,
        ),
      )
      return rows.map((r) => decodeSaga(r.data))
    },
    async list({ name, status, limit }) {
      const where: SQL[] = []
      if (name !== undefined) where.push(sql`name = ${name}`)
      if (status?.length)
        where.push(
          sql`status in (${sql.join(
            status.map((s) => sql`${s}`),
            sql`, `,
          )})`,
        )
      const filter = where.length ? sql`where ${sql.join(where, sql` and `)}` : sql``
      const rows = rowsOf(
        await db.execute(
          sql`select data from ${t} ${filter} order by created_at desc limit ${limit}`,
        ),
      )
      return rows.map((r) => decodeSaga(r.data))
    },
  }
}
