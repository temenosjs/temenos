import { createApp } from 'temenos'
import { mikroOrm } from '../../src'
import { orm } from './db'
import { loanRoutes } from './loans.service'

// #region app
// src/app.ts
export const app = createApp()
  .use(mikroOrm(orm, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
// #endregion app
