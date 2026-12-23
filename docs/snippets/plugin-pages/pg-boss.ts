// #region app
// src/app.ts
import { pgBoss } from '@temenosjs/pg-boss'
import { createApp } from 'temenos'
import { env } from './config/env'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(pgBoss({ url: env.DATABASE_URL }))
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
// #endregion app
