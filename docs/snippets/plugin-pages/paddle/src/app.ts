// #region app
// src/app.ts
import { paddle } from '@temenosjs/paddle'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(paddle()).use(finePaymentRoutes).use(fineListeners)
// #endregion app
