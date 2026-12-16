// #region app
// src/app.ts
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import { booksRoutes } from '../../library/src/modules/books/books.routes'
import { env } from './config/env'
import { db } from './database/db'
import { suggestionsRoutes } from './modules/suggestions/suggestions.routes'

export const app = createApp({ docs: { title: 'Library' } })
  .use(drizzle(db))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(booksRoutes)
  .use(suggestionsRoutes)
// #endregion app

export type App = typeof app
