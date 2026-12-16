import { getTableName, type SQL, sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { SagaStore } from 'temenos'
import { decodeSaga, encodeSaga, FINISHED } from '../saga-data'
import { type Executor, rowsOf } from './rows'

/**
 * The table where sagas keep their state (SQLite), so a saga carries on after a crash or a
 * restart. Pass it to `drizzle(db, { sagas })`. Times are milliseconds since the epoch.
 *
 * @example
 * // src/database/schema.ts
 * export const sagaRuns = sagaTable()
 */
export function sagaTable(name = 'saga_runs') {
  return sqliteTable(
    name,
    {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      status: text('status').notNull(),
      version: integer('version').notNull(),
      wakeAt: integer('wake_at', { mode: 'timestamp_ms' }),
      data: text('data').notNull(),
      createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
      updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    },
    (table) => [
      index(`${name}_wake_idx`).on(table.wakeAt),
      index(`${name}_name_idx`).on(table.name, table.createdAt),
    ],
  )
}

/** The saga table's type, whatever its name. */
export type SagaTable = ReturnType<typeof sagaTable>

const at = (date: Date | null) => (date ? date.getTime() : null)

/** The store sagas use: the record kept whole as JSON, its version checked on every update. */
export function sagaStore(db: Executor, table: SagaTable): SagaStore {
  const t = sql.identifier(getTableName(table))
  const all = async (tx: unknown, query: SQL) =>
    rowsOf(await ((tx as Executor | undefined) ?? db).all(query))
  const finished = sql.join(
    FINISHED.map((s) => sql`${s}`),
    sql`, `,
  )
  return {
    async insert(tx, record) {
      const rows = await all(
        tx,
        sql`insert into ${t} (id, name, status, version, wake_at, data, created_at, updated_at)
            values (${record.id}, ${record.name}, ${record.status}, ${record.version},
              ${at(record.wakeAt)}, ${encodeSaga(record)}, ${at(record.createdAt)}, ${at(record.updatedAt)})
            on conflict (id) do nothing returning id`,
      )
      return rows.length > 0
    },
    async get(id) {
      const rows = await all(undefined, sql`select data from ${t} where id = ${id}`)
      return rows[0] ? decodeSaga(rows[0].data) : undefined
    },
    async update(tx, record, expected) {
      const rows = await all(
        tx,
        sql`update ${t} set status = ${record.status}, version = ${record.version},
              wake_at = ${at(record.wakeAt)}, data = ${encodeSaga(record)},
              updated_at = ${at(record.updatedAt)}
            where id = ${record.id} and version = ${expected} returning id`,
      )
      return rows.length > 0
    },
    async due({ now, limit }) {
      const rows = await all(
        undefined,
        sql`select data from ${t} where status not in (${finished}) and wake_at <= ${now.getTime()}
            order by wake_at limit ${limit}`,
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
      const rows = await all(
        undefined,
        sql`select data from ${t} ${filter} order by created_at desc limit ${limit}`,
      )
      return rows.map((r) => decodeSaga(r.data))
    },
  }
}
