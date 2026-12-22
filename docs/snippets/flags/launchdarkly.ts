// #region app
// src/app.ts
import { launchdarkly } from '@temenosjs/launchdarkly'
import { createApp } from 'temenos'
import { fineRoutes } from './fines'

export const app = createApp()
  .use(launchdarkly()) // LAUNCHDARKLY_SDK_KEY
  .use(fineRoutes)
// #endregion app
