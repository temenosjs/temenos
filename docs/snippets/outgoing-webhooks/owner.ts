import { memoryWebhookStore, webhookEvent, webhookRoutes, webhooks } from '@temenosjs/webhooks'
import { createApp } from 'temenos'
import { LoanCreated } from './app'

const store = memoryWebhookStore()

// #region owner
export const app = createApp()
  .use(
    webhooks({
      store,
      events: [webhookEvent(LoanCreated, { owner: (loan) => loan.memberId })],
    }),
  )
  .use(webhookRoutes('/webhooks', { owner: (user) => user.id }))
// #endregion owner
