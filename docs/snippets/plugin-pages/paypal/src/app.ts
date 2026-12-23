// #region app
// src/app.ts
import { paypal } from '@temenosjs/paypal'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(paypal()).use(finePaymentRoutes).use(fineListeners)
// #endregion app
