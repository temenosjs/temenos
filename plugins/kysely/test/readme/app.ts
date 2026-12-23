import { createApp } from 'temenos'
import { kysely } from '../../src'
import { db, pool } from './db'
import { loanRoutes } from './loans.service'

// #region app
// src/app.ts
export const app = createApp()
  .use(kysely(db, { pool, outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
// #endregion app
