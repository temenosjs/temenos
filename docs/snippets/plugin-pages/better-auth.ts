// #region app
// src/app.ts
import { betterAuth } from '@temenosjs/better-auth'
import { createApp } from 'temenos'
import { auth } from './auth/auth'
import { loanRoutes } from './modules/loans/my-loans.routes'

export const app = createApp()
  .use(betterAuth(auth)) // BETTER_AUTH_SECRET, BETTER_AUTH_URL
  .use(loanRoutes)
// #endregion app

export const other = createApp().use(
  // #region limits
  betterAuth(auth, {
    rateLimit: {
      perAddress: { max: 20, per: '1m' }, // one address, all accounts
      perAccount: { max: 5, per: '15m' }, // one account, all addresses
    },
  }),
  // #endregion limits
)
