import { createApp } from 'temenos'
import { typeorm } from '../../src'
import { db } from './db'
import { loanRoutes } from './loans.service'

// #region app
// src/app.ts
export const app = createApp()
  .use(typeorm(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
// #endregion app
