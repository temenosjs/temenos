// #region app
// src/app.ts
import { bullmq } from '@temenosjs/bullmq'
import { createApp } from 'temenos'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(bullmq()) // REDIS_URL
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
// #endregion app
