// services/catalog/src/modules/books/books.service.ts
import {
  BookAdded,
  CopyReserved,
  LoanReturned,
  NoCopyLeft,
  ReleaseCopy,
  ReserveCopy,
} from '@library/contracts'
import { and, asc, eq, gt, sql } from 'drizzle-orm'
import { emit, handle, on, type Static, transaction } from 'temenos'
import { db } from '../../database/db'
import { BookError, books, type NewBook } from './books.schema'

// #region service
export const bookService = {
  list() {
    return db.select().from(books).orderBy(asc(books.title))
  },

  async get(id: string) {
    const [book] = await db.select().from(books).where(eq(books.id, id))
    if (!book) throw BookError.NOT_FOUND()
    return book
  },

  add(input: Static<typeof NewBook>) {
    return transaction(async () => {
      const [book] = await db
        .insert(books)
        .values({ ...input, available: input.copies })
        .returning()
      if (!book) throw new Error('insert returned no row')
      // stored with the book, published after the commit: never lost, never sent for a rollback
      emit(BookAdded, { bookId: book.id, title: book.title, author: book.author })
      return book
    })
  },

  // ReserveCopy: take one copy off the shelf, and say whether it worked
  reserve(bookId: string) {
    return transaction(async () => {
      const taken = await db
        .update(books)
        .set({ available: sql`${books.available} - 1` })
        .where(and(eq(books.id, bookId), gt(books.available, 0)))
        .returning({ id: books.id })
      if (taken.length > 0) emit(CopyReserved, { bookId })
      else emit(NoCopyLeft, { bookId })
    })
  },

  // ReleaseCopy, or a loan returned: the copy is back on the shelf
  release(bookId: string) {
    return db
      .update(books)
      .set({ available: sql`least(${books.available} + 1, ${books.copies})` })
      .where(eq(books.id, bookId))
  },
}
// #endregion service

// #region messages
// What other services ask of the catalog (commands it owns), and what it reacts to (events).
// Each is .use()d in app.ts and named, so a retry skips the ones that finished.
export const reserveCopy = handle(ReserveCopy, async function reserveCopy({ bookId }) {
  await bookService.reserve(bookId)
})
export const releaseCopy = handle(ReleaseCopy, async function releaseCopy({ bookId }) {
  await bookService.release(bookId)
})
export const shelveReturnedCopy = on(LoanReturned, async function shelveReturnedCopy({ bookId }) {
  await bookService.release(bookId)
})
// #endregion messages
