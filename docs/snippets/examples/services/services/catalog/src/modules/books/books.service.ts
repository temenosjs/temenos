import { eq } from 'drizzle-orm'
import { db } from '../../database/db'
import { books } from './books.schema'

export const booksService = {
  // #region stock
  /** What the loans service needs to know about a book, and nothing more. */
  async stock(id: number) {
    const [book] = await db
      .select({ id: books.id, title: books.title, copies: books.copies })
      .from(books)
      .where(eq(books.id, id))
    return book ?? null
  },
  // #endregion stock
}
