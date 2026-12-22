import { jobsDashboard } from '@temenosjs/jobs-dashboard'
import { background, createApp, defineEnv, routes, t } from 'temenos'
import { sendReminder } from './jobs'

const env = defineEnv({
  JOBS_DASHBOARD_PASSWORD: t.String({
    minLength: 16,
    secret: true,
    default: 'local-only-password',
  }),
})

// #region password
// src/app.ts
export const app = createApp()
  .use(jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD }))
  .use(sendReminder)
// #endregion password

// #region allow
export const adminOnly = jobsDashboard({
  allow: ({ user }) => user?.role === 'admin',
})
// #endregion allow

// #region view-only
// members of the support team may look, only admins may change anything
const supportTeam = ['u-7', 'u-9']

export const supportMayLook = jobsDashboard({
  allow: ({ user, action }) =>
    user?.role === 'admin' || (action === 'view' && supportTeam.includes(user?.id ?? '')),
})
// #endregion view-only

// #region own
// src/ops/ops.routes.ts: a page of your own on the same functions
export const opsRoutes = routes('/ops')
  .get('/failed-jobs', () => background.list({ state: 'failed', limit: 20 }), { role: 'admin' })
  .post(
    '/failed-jobs/:job/:id/retry',
    async ({ params }) => ({ retried: await background.retry(params.job, params.id) }),
    { role: 'admin' },
  )
// #endregion own
