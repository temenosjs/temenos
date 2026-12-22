import { fcm } from '@temenosjs/fcm'
import { webPush } from '@temenosjs/web-push'
import { createApp, notifications } from 'temenos'
import { LoanDue } from './loans'

export const browsers = () =>
  // #region web-push
  createApp()
    .use(webPush({ subject: 'mailto:help@library.example' })) // how a push service can reach you
    .use(notifications({ types: [LoanDue] }))
// #endregion web-push

export const phones = () =>
  // #region fcm
  createApp()
    .use(fcm()) // the service account's JSON in FCM_CREDENTIALS
    .use(notifications({ types: [LoanDue] }))
// #endregion fcm
