// #region app
// src/app.ts
import { meilisearch } from '@temenosjs/meilisearch'
import { createApp } from 'temenos'
import { bookIndexing, bookRemoval, searchRoutes } from './modules/books/books.search'

export const app = createApp()
  .use(meilisearch({ prefix: 'library-' })) // MEILISEARCH_URL, MEILISEARCH_API_KEY
  .use(bookIndexing)
  .use(bookRemoval)
  .use(searchRoutes)
// #endregion app
