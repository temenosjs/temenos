// #region app
// src/app.ts
import { paystack } from '@temenosjs/paystack'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(paystack()).use(finePaymentRoutes).use(fineListeners)
// #endregion app
