import { memoryWebhookStore, webhookEvent, webhookRoutes, webhooks } from '@temenosjs/webhooks'
import { createApp, emit, event, routes, t, tenantFromHeader } from 'temenos'

// #region events
export const LoanCreated = event(
  'loan.created',
  t.Object({ loanId: t.String(), memberId: t.String() }),
)
export const FinePaid = event(
  'fine.paid',
  t.Object({
    fineId: t.String(),
    memberId: t.String(),
    amount: t.Integer(),
    gatewayRef: t.String(),
  }),
)
// #endregion events

export const webhookOptions = {
  store: memoryWebhookStore(),
  events: [
    LoanCreated,
    webhookEvent(FinePaid, {
      description: 'A member paid a fine',
      data: ({ fineId, memberId, amount }) => ({ fineId, memberId, amount }),
    }),
  ],
}

// #region emit
export const loanModule = routes('/loans').post(
  '/',
  ({ body }) => {
    const loan = { loanId: 'l-7', memberId: body.memberId }
    emit(LoanCreated, loan) // reaches your listeners, and now your customers too
    return loan
  },
  { body: t.Object({ memberId: t.String() }) },
)
// #endregion emit

// #region app
export const app = createApp({ tenant: tenantFromHeader() })
  .use(webhooks(webhookOptions))
  .use(webhookRoutes('/webhooks', { role: 'admin' }))
  .use(loanModule)
// #endregion app
