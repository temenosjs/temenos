// #region app
// src/app.ts: plugins first, then modules
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import './auth/user'
import { env } from './config/env'
import { db } from './database/db'
import { booksRoutes } from './modules/books/books.routes'
import { membersRoutes } from './modules/members/members.routes'

export const app = createApp({ docs: { title: 'Library API' } })
  .use(drizzle(db))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(booksRoutes)
  .use(membersRoutes)

export type App = typeof app
// #endregion app
