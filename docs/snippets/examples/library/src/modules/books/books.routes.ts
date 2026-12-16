// #region routes
// src/modules/books/books.routes.ts
import { resource } from '@temenosjs/drizzle'
import { books } from './books.schema'

export const booksRoutes = resource(books, {
  prefix: '/books',
  // anyone may browse the catalogue; only a librarian changes it
  access: { list: 'public', view: 'public', create: 'admin', update: 'admin', delete: 'admin' },
  filter: ['author'],
  sort: ['title', 'createdAt'],
  search: ['title', 'author'],
})
// #endregion routes
