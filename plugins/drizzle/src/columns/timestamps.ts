import { timestamp } from 'drizzle-orm/pg-core'

/**
 * `createdAt` and `updatedAt`, both set for you: `createdAt` when the row is inserted,
 * `updatedAt` on every insert and every `db.update(...).set(...)`. Stored with the time zone, read
 * back as a `Date`, sent to clients as an ISO string.
 *
 * @example
 * import { pgTable, serial, text } from 'drizzle-orm/pg-core'
 * import { timestamps } from '@temenosjs/drizzle/columns'
 *
 * export const books = pgTable('books', {
 *   id: serial('id').primaryKey(),
 *   title: text('title').notNull(),
 *   ...timestamps(),
 * })
 */
export function timestamps() {
  return {
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  }
}
