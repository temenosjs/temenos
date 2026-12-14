import { sql } from 'drizzle-orm'
import { datetime } from 'drizzle-orm/mysql-core'

/**
 * `createdAt` and `updatedAt`, both set for you: `createdAt` when the row is inserted,
 * `updatedAt` on every insert and every `db.update(...).set(...)`. Stored as UTC `DATETIME(3)`,
 * read back as a `Date`, sent to clients as an ISO string.
 *
 * @example
 * import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
 * import { timestamps } from '@temenosjs/drizzle/mysql/columns'
 *
 * export const books = mysqlTable('books', {
 *   id: int('id').autoincrement().primaryKey(),
 *   title: varchar('title', { length: 255 }).notNull(),
 *   ...timestamps(),
 * })
 */
export function timestamps() {
  return {
    createdAt: datetime('created_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`(utc_timestamp(3))`),
    updatedAt: datetime('updated_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`(utc_timestamp(3))`)
      .$onUpdate(() => new Date()),
  }
}
