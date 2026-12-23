// #region app
// src/app.ts
import { ses } from '@temenosjs/ses'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(ses({ from: env.MAIL_FROM })) // AWS_REGION and the usual AWS credentials
  .use(reminderMailRoutes)
// #endregion app
