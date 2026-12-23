// #region app
// src/app.ts
import { sqs } from '@temenosjs/sqs'
import { createApp } from 'temenos'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(sqs({ region: 'ap-south-1' })) // credentials from the usual AWS places
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
// #endregion app
