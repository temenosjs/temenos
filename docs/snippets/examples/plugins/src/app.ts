// #region app
// src/app.ts: what `tmn add` wrote, plus the new modules and their listeners and job
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { pgBoss } from '@temenosjs/pg-boss'
import { redis } from '@temenosjs/redis'
import { resend } from '@temenosjs/resend'
import { stripe } from '@temenosjs/stripe'
import { createApp } from 'temenos'
import { booksRoutes } from '../../library/src/modules/books/books.routes'
import './auth/user'
import { env } from './config/env'
import { db } from './database/db'
import { outboxEvents } from './database/schema'
import { finesRoutes } from './modules/fines/fines.routes'
import { finesListeners, overdueFines } from './modules/fines/fines.service'
import { loansRoutes } from './modules/loans/loans.routes'
import { loansListeners } from './modules/loans/loans.service'

export const app = createApp({ docs: { title: 'Library' } })
  .use(drizzle(db, { outbox: outboxEvents }))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(pgBoss({ url: env.DATABASE_URL }))
  .use(redis({ optional: true }))
  .use(resend({ from: env.MAIL_FROM }))
  .use(stripe())
  .use(booksRoutes)
  .use(loansRoutes)
  .use(loansListeners)
  .use(finesRoutes)
  .use(finesListeners)
  .use(overdueFines)
// #endregion app

export type App = typeof app
