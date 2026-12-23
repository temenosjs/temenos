import { bullmq } from '@temenosjs/bullmq'
import { createApp } from 'temenos'
import { loanRoutes, sendReminder } from './modules/loans/loans.jobs'

// #region worker
// the API adds jobs and runs none
export const api = createApp()
  .use(bullmq({ process: false }))
  .use(sendReminder)
  .use(loanRoutes)

// a second app, with the same jobs, runs them
export const worker = createApp()
  .use(bullmq({ concurrency: 20 }))
  .use(sendReminder)
// #endregion worker
