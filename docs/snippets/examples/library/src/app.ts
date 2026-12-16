// #region app
// src/app.ts: plugins first, then modules
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import './auth/user'
import { env } from './config/env'
import { db } from './database/db'
import { booksRoutes } from './modules/books/books.routes'
import { loansRoutes } from './modules/loans/loans.routes'

export const app = createApp({ docs: { title: 'Library' } })
  .use(drizzle(db))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(booksRoutes)
  .use(loansRoutes)

// the type a frontend imports for a typed client
export type App = typeof app
// #endregion app
