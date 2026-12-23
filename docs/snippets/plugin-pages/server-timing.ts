import { serverTiming } from '@temenosjs/server-timing'
import { createApp } from 'temenos'
import { loanRoutes } from './modules/loans/loans.jobs'

// #region app
// src/app.ts
export const app = createApp()
  .use(serverTiming()) // before your modules: routes added earlier are not timed
  .use(loanRoutes)
// #endregion app

export const inProduction =
  // #region production
  serverTiming({
    enabled: true, // it is off in production unless you say so
    allow: ({ user }) => user?.role === 'admin', // only admins get the header
  })
// #endregion production
