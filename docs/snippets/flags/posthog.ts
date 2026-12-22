// #region app
// src/app.ts
import { posthog } from '@temenosjs/posthog'
import { createApp } from 'temenos'
import { fineRoutes } from './fines'

export const app = createApp()
  .use(posthog()) // POSTHOG_PROJECT_TOKEN, POSTHOG_SECRET_KEY, POSTHOG_HOST
  .use(fineRoutes)
// #endregion app
