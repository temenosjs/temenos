import { getTableName, sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { InboxStore } from 'temenos'
import { type Executor, NOW_MS, rowsOf } from './rows'

/**
 * The table that de-duplicates messages from a broker (SQLite). Pass it to `drizzle(db, { inbox })`:
 * each listener of an event that crosses services records the message here in its own transaction,
 * so a message delivered twice runs once. Times are milliseconds since the epoch.
 *
 * @example
 * // src/database/schema.ts
 * export const inboxMessages = inboxTable()
 */
export function inboxTable(name = 'inbox_messages') {
  return sqliteTable(
    name,
    {
      consumer: text('consumer').notNull(),
      id: text('id').notNull(),
      handledAt: integer('handled_at', { mode: 'timestamp_ms' })
        .notNull()
        .default(sql.raw(`(${NOW_MS})`)),
    },
    (table) => [
      primaryKey({ columns: [table.consumer, table.id] }),
      index(`${name}_handled_idx`).on(table.handledAt),
    ],
  )
}

/** The inbox table's type, whatever its name. */
export type InboxTable = ReturnType<typeof inboxTable>

/** The store the broker consumer uses: one insert that ignores a conflict on `(consumer, id)`. */
export function inboxStore(db: Executor, table: InboxTable): InboxStore {
  const t = sql.identifier(getTableName(table))
  return {
    async record(tx, consumer, id) {
      const rows = await ((tx as Executor | undefined) ?? db).all(
        sql`insert into ${t} (consumer, id) values (${consumer}, ${id})
            on conflict (consumer, id) do nothing returning id`,
      )
      return rowsOf(rows).length > 0
    },
    async prune(olderThan) {
      const rows = await db.all(
        sql`delete from ${t} where handled_at < ${olderThan.getTime()} returning 1`,
      )
      return rowsOf(rows).length
    },
  }
}
