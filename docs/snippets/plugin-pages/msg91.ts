// #region app
// src/app.ts
import { msg91 } from '@temenosjs/msg91'
import { createApp } from 'temenos'
import { reminderRoutes } from './modules/loans/reminders.routes'

export const app = createApp()
  .use(msg91({ templates: { 'due-reminder': '64f0c0ffee0123456789abcd' } })) // MSG91_AUTH_KEY
  .use(reminderRoutes)
// #endregion app
