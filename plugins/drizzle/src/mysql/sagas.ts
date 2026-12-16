import { getTableName, type SQL, sql } from 'drizzle-orm'
import { datetime, index, int, json, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import type { SagaStore } from 'temenos'
import { decodeSaga, encodeSaga, FINISHED } from '../saga-data'
import type { DrizzleClient } from './plugin'
import { type Executor, rowsOf, utc } from './rows'

/**
 * The table where sagas keep their state (MySQL and MariaDB), so a saga carries on after a crash
 * or a restart, on any instance. Pass it to `drizzle(db, { sagas })`. Times are UTC.
 *
 * @example
 * // src/database/schema.ts
 * export const sagaRuns = sagaTable()
 */
export function sagaTable(name = 'saga_runs') {
  return mysqlTable(
    name,
    {
      id: varchar('id', { length: 100 }).primaryKey(),
      name: varchar('name', { length: 255 }).notNull(),
      status: varchar('status', { length: 16 }).notNull(),
      version: int('version').notNull(),
      wakeAt: datetime('wake_at', { fsp: 3 }),
      data: json('data').notNull(),
      createdAt: datetime('created_at', { fsp: 3 }).notNull(),
      updatedAt: datetime('updated_at', { fsp: 3 }).notNull(),
    },
    (table) => [
      index(`${name}_wake_idx`).on(table.wakeAt),
      index(`${name}_name_idx`).on(table.name, table.createdAt),
    ],
  )
}

/** The saga table's type, whatever its name. */
export type SagaTable = ReturnType<typeof sagaTable>

const affected = (result: unknown): number => {
  const header = Array.isArray(result) ? result[0] : result
  return Number((header as { affectedRows?: unknown } | null)?.affectedRows ?? 0)
}

const at = (date: Date | null) => (date ? utc(date) : null)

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
        sql`insert ignore into ${t} (id, name, status, version, wake_at, data, created_at, updated_at)
            values (${record.id}, ${record.name}, ${record.status}, ${record.version},
              ${at(record.wakeAt)}, ${encodeSaga(record)}, ${at(record.createdAt)}, ${at(record.updatedAt)})`,
      )
      return affected(result) > 0
    },
    async get(id) {
      const rows = rowsOf(await db.execute(sql`select data from ${t} where id = ${id}`))
      return rows[0] ? decodeSaga(rows[0].data) : undefined
    },
    async update(tx, record, expected) {
      const result = await run(
        tx,
        sql`update ${t} set status = ${record.status}, version = ${record.version},
              wake_at = ${at(record.wakeAt)}, data = ${encodeSaga(record)},
              updated_at = ${at(record.updatedAt)}
            where id = ${record.id} and version = ${expected}`,
      )
      return affected(result) > 0
    },
    async due({ now, limit }) {
      const rows = rowsOf(
        await db.execute(
          sql`select data from ${t} where status not in (${finished}) and wake_at <= ${utc(now)}
              order by wake_at limit ${limit}`,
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
