import { routes } from 'temenos'

export const brokenRoutes = routes('/broken', { public: true }).get('/', () => {
  throw new Error('the shelf fell over')
})

// #region app
// src/app.ts
import { sentry } from '@temenosjs/sentry'
import { createApp } from 'temenos'
import { env } from './config/env'
import { loanRoutes } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(sentry({ release: env.GIT_SHA })) // first, so it sees every error. SENTRY_DSN
  .use(loanRoutes)
// #endregion app

export const broken = createApp().use(sentry()).use(brokenRoutes)
