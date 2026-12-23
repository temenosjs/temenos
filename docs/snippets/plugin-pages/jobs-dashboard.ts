// #region app
// src/app.ts
import { jobsDashboard } from '@temenosjs/jobs-dashboard'
import { pgBoss } from '@temenosjs/pg-boss'
import { createApp } from 'temenos'
import { env } from './config/env'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(pgBoss({ url: env.DATABASE_URL }))
  .use(jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD })) // open /admin/jobs
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
// #endregion app
