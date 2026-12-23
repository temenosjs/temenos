// #region app
// src/app.ts
import { memcached } from '@temenosjs/memcached'
import { createApp } from 'temenos'
import { catalogRoutes } from './modules/books/catalog.routes'

export const app = createApp()
  .use(memcached({ prefix: 'library:' })) // MEMCACHED_SERVERS
  .use(catalogRoutes)
// #endregion app
