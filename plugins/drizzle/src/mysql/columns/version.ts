import { int } from 'drizzle-orm/mysql-core'

/**
 * A row version for optimistic locking: it starts at 1 and `updateVersioned()` raises it by one on
 * every change, so a second editor gets `409 STALE_VERSION` instead of silently overwriting.
 *
 * @example
 * import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
 * import { version } from '@temenosjs/drizzle/mysql/columns'
 *
 * export const books = mysqlTable('books', {
 *   id: int('id').autoincrement().primaryKey(),
 *   title: varchar('title', { length: 255 }).notNull(),
 *   ...version(),
 * })
 */
export function version() {
  return { version: int('version').notNull().default(1) }
}
