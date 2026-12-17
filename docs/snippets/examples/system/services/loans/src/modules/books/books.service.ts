// services/loans/src/modules/books/books.service.ts
import { BookAdded } from '@library/contracts'
import { inArray } from 'drizzle-orm'
import { readModel } from 'temenos'
import { db } from '../../database/db'
import { bookTitles } from './books.schema'

// #region read-model
// Kept up to date by the catalog's events, so showing a loan never needs a call to the catalog.
// tmn replay book-titles rebuilds it from the messages the broker keeps.
export const bookTitlesCopy = readModel('book-titles', {
  reset: () => db.delete(bookTitles),
}).from(BookAdded, async function copyBookTitle({ bookId, title }) {
  // an upsert: applying the same message twice leaves the same row
  await db
    .insert(bookTitles)
    .values({ bookId, title })
    .onConflictDoUpdate({ target: bookTitles.bookId, set: { title } })
})
// #endregion read-model

export const bookTitleService = {
  async titles(bookIds: string[]): Promise<Map<string, string>> {
    if (bookIds.length === 0) return new Map()
    const rows = await db.select().from(bookTitles).where(inArray(bookTitles.bookId, bookIds))
    return new Map(rows.map((row) => [row.bookId, row.title]))
  },
}
