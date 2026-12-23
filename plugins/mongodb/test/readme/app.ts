import { createApp } from 'temenos'
import { mongodb } from '../../src'
import { db } from './db'
import { loanRoutes } from './loans.service'

// #region app
// src/app.ts
export const app = createApp()
  .use(mongodb(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
// #endregion app
