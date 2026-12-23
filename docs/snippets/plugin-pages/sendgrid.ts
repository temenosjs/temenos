// #region app
// src/app.ts
import { sendgrid } from '@temenosjs/sendgrid'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(sendgrid({ from: env.MAIL_FROM })) // SENDGRID_API_KEY
  .use(reminderMailRoutes)
// #endregion app
