// #region app
// src/app.ts
import { twilio } from '@temenosjs/twilio'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderRoutes } from './modules/loans/reminders.routes'

export const app = createApp()
  .use(
    twilio({
      from: env.TWILIO_FROM,
      templates: { 'due-reminder': 'Please return {{title}} by {{dueOn}}.' },
    }),
  )
  .use(reminderRoutes)
// #endregion app

export const others = [
  // #region sender
  twilio({
    messagingServiceSid: 'MG0123456789abcdef0123456789abcdef', // instead of `from`
    templates: {
      'due-reminder': { contentSid: 'HX0123456789abcdef0123456789abcdef' },
    },
  }),
  // #endregion sender
]
