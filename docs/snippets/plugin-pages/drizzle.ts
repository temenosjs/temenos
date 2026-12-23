// #region app
// src/app.ts
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import { db } from './database/db'
import { outboxEvents } from './database/schema'
import { bookRoutes, loanRoutes } from './modules/loans/loans.service'

export const app = createApp()
  .use(drizzle(db, { outbox: outboxEvents })) // before the modules
  .use(bookRoutes)
  .use(loanRoutes)
// #endregion app
