// #region app
// src/app.ts
import { resend } from '@temenosjs/resend'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(resend({ from: env.MAIL_FROM })) // RESEND_API_KEY
  .use(reminderMailRoutes)
// #endregion app
