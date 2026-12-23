// #region app
// src/app.ts
import { stripe } from '@temenosjs/stripe'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp()
  .use(stripe()) // STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
  .use(fineListeners)
  .use(finePaymentRoutes)
// #endregion app
