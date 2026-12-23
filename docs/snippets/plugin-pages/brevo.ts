// #region app
// src/app.ts
import { brevo } from '@temenosjs/brevo'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(brevo({ from: env.MAIL_FROM })) // BREVO_API_KEY
  .use(reminderMailRoutes)
// #endregion app
