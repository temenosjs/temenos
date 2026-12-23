// #region app
// src/app.ts
import { mailgun } from '@temenosjs/mailgun'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(mailgun({ from: env.MAIL_FROM })) // MAILGUN_API_KEY, MAILGUN_DOMAIN
  .use(reminderMailRoutes)
// #endregion app
