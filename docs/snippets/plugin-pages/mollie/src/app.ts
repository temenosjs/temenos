// #region app
// src/app.ts
import { mollie } from '@temenosjs/mollie'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(mollie()).use(finePaymentRoutes).use(fineListeners)
// #endregion app
