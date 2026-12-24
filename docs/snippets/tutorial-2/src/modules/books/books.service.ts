// #region service
// src/modules/books/books.service.ts: the same methods as in part 1, over a table
import { and, eq } from 'drizzle-orm'
import { NotFoundException, type Static } from 'temenos'
import { db } from '../../database/db'
import { BookError, books, type NewBook } from './books.schema'

export const booksService = {
  list() {
    return db.select().from(books).orderBy(books.id)
  },

  async add(input: Static<typeof NewBook>) {
    const [book] = await db.insert(books).values(input).returning()
    return book as typeof books.$inferSelect
  },

  async borrow(id: number) {
    // one statement: of two members who ask at once, only one gets the row back
    const [book] = await db
      .update(books)
      .set({ available: false })
      .where(and(eq(books.id, id), eq(books.available, true)))
      .returning()
    if (book) return book
    const [exists] = await db.select({ id: books.id }).from(books).where(eq(books.id, id))
    if (!exists) throw new NotFoundException(`Book ${id} not found`)
    throw BookError.ALREADY_ON_LOAN()
  },
}
// #endregion service
