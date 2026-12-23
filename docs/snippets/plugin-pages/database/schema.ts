// #region tables
// src/database/schema.ts
import { inboxTable, outboxTable } from '@temenosjs/drizzle'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'

export const books = pgTable('books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  isbn: text('isbn').notNull().unique(),
  available: boolean('available').notNull().default(true),
})

export const loans = pgTable('loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  bookId: integer('book_id')
    .notNull()
    .references(() => books.id),
})

export const outboxEvents = outboxTable() // events, saved with your data
// #endregion tables

// #region inbox
export const inboxMessages = inboxTable() // messages already handled, so none is handled twice
// #endregion inbox
