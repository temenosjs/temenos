import { sql } from 'drizzle-orm'
import { integer } from 'drizzle-orm/sqlite-core'

const now = sql`(cast(unixepoch('subsec') * 1000 as integer))`

/**
 * `createdAt` and `updatedAt`, both set for you: `createdAt` when the row is inserted,
 * `updatedAt` on every insert and every `db.update(...).set(...)`. Stored as milliseconds since the
 * epoch, read back as a `Date`, sent to clients as an ISO string.
 *
 * @example
 * import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
 * import { timestamps } from '@temenosjs/drizzle/sqlite/columns'
 *
 * export const books = sqliteTable('books', {
 *   id: integer('id').primaryKey({ autoIncrement: true }),
 *   title: text('title').notNull(),
 *   ...timestamps(),
 * })
 */
export function timestamps() {
  return {
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(now)
      .$onUpdate(() => new Date()),
  }
}
