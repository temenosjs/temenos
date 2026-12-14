import { integer } from 'drizzle-orm/sqlite-core'

/**
 * A row version for optimistic locking: it starts at 1 and `updateVersioned()` raises it by one on
 * every change, so a second editor gets `409 STALE_VERSION` instead of silently overwriting.
 *
 * @example
 * import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
 * import { version } from '@temenosjs/drizzle/sqlite/columns'
 *
 * export const books = sqliteTable('books', {
 *   id: integer('id').primaryKey({ autoIncrement: true }),
 *   title: text('title').notNull(),
 *   ...version(),
 * })
 */
export function version() {
  return { version: integer('version').notNull().default(1) }
}
