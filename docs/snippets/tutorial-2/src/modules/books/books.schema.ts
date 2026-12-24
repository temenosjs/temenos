// #region table
// src/modules/books/books.schema.ts
import { boolean, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'

// The table. `tmn db generate` turns it into a migration.
export const books = pgTable('books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  available: boolean('available').notNull().default(true),
})
// #endregion table

// #region api
// What the API sends and accepts: the same two schemas as in part 1
export const Book = t.Object({
  id: t.Number(),
  title: t.String(),
  author: t.String(),
  available: t.Boolean(),
})

export const NewBook = t.Object({
  title: t.String({ minLength: 1, maxLength: 200 }),
  author: t.String({ minLength: 1, maxLength: 120 }),
})
// #endregion api

// #region errors
// A rule of this module, with its own code that clients can switch on
export const BookError = errors({
  ALREADY_ON_LOAN: [409, 'This book is already on loan'],
})
// #endregion errors
