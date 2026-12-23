// #region app
// src/app.ts
import { postmark } from '@temenosjs/postmark'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(postmark({ from: env.MAIL_FROM })) // POSTMARK_SERVER_TOKEN
  .use(reminderMailRoutes)
// #endregion app
