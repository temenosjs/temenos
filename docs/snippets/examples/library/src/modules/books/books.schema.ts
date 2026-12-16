// #region schema
// src/modules/books/books.schema.ts
import { timestamps } from '@temenosjs/drizzle/columns'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'

export const books = pgTable('books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  isbn: text('isbn').notNull().unique(),
  copies: integer('copies').notNull().default(1),
  ...timestamps(),
})
// #endregion schema
