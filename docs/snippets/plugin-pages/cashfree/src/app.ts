// #region app
// src/app.ts
import { cashfree } from '@temenosjs/cashfree'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(cashfree()).use(finePaymentRoutes).use(fineListeners)
// #endregion app
