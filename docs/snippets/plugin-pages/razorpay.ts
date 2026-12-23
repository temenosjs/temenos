// #region app
// src/app.ts
import { razorpay } from '@temenosjs/razorpay'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp()
  .use(razorpay()) // RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
  .use(fineListeners)
  .use(finePaymentRoutes)
// #endregion app
