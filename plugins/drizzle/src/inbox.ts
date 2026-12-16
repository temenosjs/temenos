import { getTableName, type SQL, sql } from 'drizzle-orm'
import { index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import type { InboxStore } from 'temenos'
import type { DrizzleClient } from './plugin'

/**
 * The table that de-duplicates messages from a broker. Spread it into your schema, generate a
 * migration, and pass it to `drizzle(db, { inbox })`. Each listener of an event that crosses
 * services records the message here in the same transaction as its own writes, so a message the
 * broker delivers twice runs once. Rows older than 7 days are deleted.
 *
 * @example
 * // src/database/schema.ts
 * export const inboxMessages = inboxTable()
 *
 * // src/app.ts
 * createApp().use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
 */
export function inboxTable(name = 'inbox_messages') {
  return pgTable(
    name,
    {
      consumer: text('consumer').notNull(),
      id: text('id').notNull(),
      handledAt: timestamp('handled_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.consumer, table.id] }),
      index(`${name}_handled_idx`).on(table.handledAt),
    ],
  )
}

/** The inbox table's type, whatever its name. */
export type InboxTable = ReturnType<typeof inboxTable>

type Executor = { execute(query: SQL): PromiseLike<unknown> }

const rowsOf = (result: unknown): Record<string, unknown>[] => {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
}

/** The store the broker consumer uses: one insert that ignores a conflict on `(consumer, id)`. */
export function inboxStore(db: DrizzleClient, table: InboxTable): InboxStore {
  const t = sql.identifier(getTableName(table))
  return {
    async record(tx, consumer, id) {
      const result = await ((tx as Executor | undefined) ?? db).execute(
        sql`insert into ${t} (consumer, id) values (${consumer}, ${id})
            on conflict (consumer, id) do nothing returning id`,
      )
      return rowsOf(result).length > 0
    },
    async prune(olderThan) {
      const result = await db.execute(
        sql`with gone as (delete from ${t} where handled_at < ${olderThan.toISOString()}::timestamptz returning 1)
            select count(*)::int as n from gone`,
      )
      return Number(rowsOf(result)[0]?.n ?? 0)
    },
  }
}
