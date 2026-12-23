// #region app
// src/app.ts
import { smtp } from '@temenosjs/smtp'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(smtp({ from: env.MAIL_FROM })) // SMTP_URL
  .use(reminderMailRoutes)
// #endregion app
