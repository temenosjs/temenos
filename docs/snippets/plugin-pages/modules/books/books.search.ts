// #region index
// src/modules/books/books.search.ts
import { defineIndex, event, indexOn, removeOn, routes, search, t } from 'temenos'

export const bookIndex = defineIndex(
  'books',
  { title: 'text', author: 'text', genre: 'keyword', year: 'number' },
  { sortable: ['title'] },
)

export interface BookDocument {
  id: string
  title: string
  author: string
  genre: string
  year: number
}
// #endregion index

// #region search
export const searchRoutes = routes('/search', { public: true }).get(
  '/',
  ({ query }) =>
    search.query<BookDocument>(bookIndex, {
      q: query.q,
      ...(query.genre && { filter: { genre: query.genre } }),
      facets: ['genre'],
    }),
  { query: t.Object({ q: t.String({ default: '' }), genre: t.Optional(t.String()) }) },
)
// #endregion search

// #region sync
// emit these where a book is saved or removed; the index follows
const Book = t.Object({
  id: t.String(),
  title: t.String(),
  author: t.String(),
  genre: t.String(),
  year: t.Number(),
})
export const BookSaved = event('book.saved', Book)
export const BookRemoved = event('book.removed', t.Object({ id: t.String() }))

export const bookIndexing = indexOn(bookIndex, BookSaved, (book) => book)
export const bookRemoval = removeOn(bookIndex, BookRemoved, ({ id }) => id)
// #endregion sync
