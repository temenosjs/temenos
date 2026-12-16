import { createApp, emit, event, readModel, t } from 'temenos'

// packages/contracts: what the catalog service publishes
export const BookUpdated = event(
  'catalog.book-updated',
  t.Object({ bookId: t.String(), title: t.String() }),
  { version: 1 },
)
export const BookRemoved = event('catalog.book-removed', t.Object({ bookId: t.String() }), {
  version: 1,
})

export const catalog = createApp({ service: { name: 'catalog' } })
  .post('/books/:id/:title', ({ params }) => {
    emit(BookUpdated, { bookId: params.id, title: params.title })
    return 'ok'
  })
  .delete('/books/:id', ({ params }) => {
    emit(BookRemoved, { bookId: params.id })
    return 'ok'
  })

// stands in for a book_titles table in the loans database
export const bookTitlesTable = new Map<string, string>()

// #region read-model
// services/loans/src/modules/books/book-titles.read-model.ts
export const bookTitles = readModel('book-titles', {
  // tmn replay empties the copy first, then fills it again from the broker
  reset: () => bookTitlesTable.clear(), // db.delete(bookTitlesTable)
})
  .from(BookUpdated, ({ bookId, title }) => {
    bookTitlesTable.set(bookId, title) // an upsert: safe to apply twice
  })
  .from(BookRemoved, ({ bookId }) => {
    bookTitlesTable.delete(bookId)
  })
// #endregion read-model

export const loans = createApp({ service: { name: 'loans' } })
  .use(bookTitles)
  .get('/titles/:id', ({ params }) => ({ title: bookTitlesTable.get(params.id) ?? null }))
