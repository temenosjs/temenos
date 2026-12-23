// #region app
// services/catalog/src/app.ts: a whole Temenos JS app, with a name
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import { env } from './config/env'
import { db } from './database/db'
import { booksRoutes, stockRoutes } from './modules/books/books.routes'

export const app = createApp({ service: { name: 'catalog' }, docs: { title: 'Catalog' } })
  .use(drizzle(db))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(booksRoutes)
  .use(stockRoutes)

// the loans service imports this type, and only the type
export type App = typeof app
// #endregion app
