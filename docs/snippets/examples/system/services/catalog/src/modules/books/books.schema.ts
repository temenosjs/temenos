// #region schema
// services/catalog/src/modules/books/books.schema.ts
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'

export const books = pgTable('books', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  copies: integer('copies').notNull(),
  available: integer('available').notNull(), // copies not lent out
})

export const Book = t.Object({
  id: t.String(),
  title: t.String(),
  author: t.String(),
  copies: t.Integer(),
  available: t.Integer(),
})
export const NewBook = t.Object({
  title: t.String({ minLength: 1 }),
  author: t.String({ minLength: 1 }),
  copies: t.Integer({ minimum: 1 }),
})

export const BookError = errors({ NOT_FOUND: [404, 'No such book'] })
// #endregion schema
