// #region app
// src/app.ts
import { redis } from '@temenosjs/redis'
import { createApp } from 'temenos'
import { catalogRoutes } from './modules/books/catalog.routes'

export const app = createApp()
  .use(redis({ optional: true })) // REDIS_URL
  .use(catalogRoutes)
// #endregion app
