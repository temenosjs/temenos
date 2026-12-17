// #region table
// services/loans/src/modules/books/books.schema.ts: a copy of what loans needs from the catalog
import { pgTable, text } from 'drizzle-orm/pg-core'

export const bookTitles = pgTable('book_titles', {
  bookId: text('book_id').primaryKey(),
  title: text('title').notNull(),
})
// #endregion table
