// #region app
// services/loans/src/app.ts
import { brokerPostgres } from '@temenosjs/broker-postgres'
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import './auth/user'
import { env } from './config/env'
import { db } from './database/db'
import { inboxMessages, outboxEvents, sagaRuns } from './database/schema'
import { bookTitlesCopy } from './modules/books/books.service'
import { BorrowBook } from './modules/loans/borrow.saga'
import { loanRoutes } from './modules/loans/loans.routes'

export const app = createApp({ service: { name: 'loans' }, docs: { title: 'Loans' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages, sagas: sagaRuns }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))
  .use(bookTitlesCopy)
  .use(BorrowBook)
  .use(loanRoutes)

export type App = typeof app
// #endregion app
