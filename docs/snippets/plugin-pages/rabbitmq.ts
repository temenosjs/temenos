// #region app
// src/app.ts
import { rabbitmq } from '@temenosjs/rabbitmq'
import { createApp } from 'temenos'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(rabbitmq()) // RABBITMQ_URL
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
// #endregion app
