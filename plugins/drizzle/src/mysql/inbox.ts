import { getTableName, type SQL, sql } from 'drizzle-orm'
import { datetime, index, mysqlTable, primaryKey, varchar } from 'drizzle-orm/mysql-core'
import type { InboxStore } from 'temenos'
import type { DrizzleClient } from './plugin'
import { type Executor, utc } from './rows'

/**
 * The table that de-duplicates messages from a broker (MySQL and MariaDB). Pass it to
 * `drizzle(db, { inbox })`: each listener of an event that crosses services records the message
 * here in its own transaction, so a message delivered twice runs once. Times are UTC.
 *
 * @example
 * // src/database/schema.ts
 * export const inboxMessages = inboxTable()
 */
export function inboxTable(name = 'inbox_messages') {
  return mysqlTable(
    name,
    {
      consumer: varchar('consumer', { length: 255 }).notNull(),
      id: varchar('id', { length: 64 }).notNull(),
      handledAt: datetime('handled_at', { fsp: 3 }).notNull().default(sql`(utc_timestamp(3))`),
    },
    (table) => [
      primaryKey({ columns: [table.consumer, table.id] }),
      index(`${name}_handled_idx`).on(table.handledAt),
    ],
  )
}

/** The inbox table's type, whatever its name. */
export type InboxTable = ReturnType<typeof inboxTable>

/** `affectedRows` of a raw `execute()` result (mysql2 answers `[header, fields]`). */
const affected = (result: unknown): number => {
  const header = Array.isArray(result) ? result[0] : result
  return Number((header as { affectedRows?: unknown } | null)?.affectedRows ?? 0)
}

/** The store the broker consumer uses: `insert ignore` on the `(consumer, id)` key. */
export function inboxStore(db: DrizzleClient, table: InboxTable): InboxStore {
  const t = sql.identifier(getTableName(table))
  return {
    async record(tx, consumer, id) {
      const result = await ((tx as Executor | undefined) ?? db).execute(
        sql`insert ignore into ${t} (consumer, id) values (${consumer}, ${id})`,
      )
      return affected(result) > 0
    },
    async prune(olderThan) {
      const result = await db.execute(
        sql`delete from ${t} where handled_at < ${utc(olderThan)}` as SQL,
      )
      return affected(result)
    },
  }
}
