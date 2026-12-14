import { integer } from 'drizzle-orm/pg-core'

/**
 * A row version for optimistic locking: it starts at 1 and `updateVersioned()` raises it by one on
 * every change. Two people editing the same row at once get a `409 STALE_VERSION` for the second
 * write instead of one silently overwriting the other.
 *
 * @example
 * import { pgTable, serial, text } from 'drizzle-orm/pg-core'
 * import { version } from '@temenosjs/drizzle/columns'
 *
 * export const books = pgTable('books', {
 *   id: serial('id').primaryKey(),
 *   title: text('title').notNull(),
 *   ...version(),
 * })
 */
export function version() {
  return { version: integer('version').notNull().default(1) }
}
