// #region app
// src/app.ts
import { typesense } from '@temenosjs/typesense'
import { createApp } from 'temenos'
import { bookIndexing, bookRemoval, searchRoutes } from './modules/books/books.search'

export const app = createApp()
  .use(typesense({ prefix: 'library-' })) // TYPESENSE_URL, TYPESENSE_API_KEY
  .use(bookIndexing)
  .use(bookRemoval)
  .use(searchRoutes)
// #endregion app
