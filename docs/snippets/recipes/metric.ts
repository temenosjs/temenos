import { createApp, metrics, routes, t } from 'temenos'

// #region metric
// loans.metrics.ts: defined once, at the top of a module file
export const loansOpened = metrics.counter('library_loans_opened_total', {
  help: 'Loans opened, by branch',
  labels: ['branch'],
})

// loans.routes.ts: counted where it happens
export const loanRoutes = routes('/loans').post(
  '/',
  ({ body }) => {
    loansOpened.inc({ branch: body.branch })
    return { ok: true }
  },
  { body: t.Object({ branch: t.String() }) },
)

// app.ts: /metrics is off until asked for, and needs a token
export const app = createApp({ ops: { metrics: { token: 'a-long-random-token-from-env' } } }).use(
  loanRoutes,
)
// #endregion metric
