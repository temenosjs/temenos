import type { WebhooksOptions } from '@temenosjs/webhooks'
// @if database=postgres
import { drizzleWebhookStore } from '@temenosjs/webhooks/drizzle'
// @end
// @if database=mysql
import { drizzleWebhookStore } from '@temenosjs/webhooks/drizzle/mysql'
// @end
// @if database=sqlite
import { drizzleWebhookStore } from '@temenosjs/webhooks/drizzle/sqlite'
// @end
import { db } from '../database/db'
import { webhookDeliveryRows, webhookEndpointRows } from './webhooks.schema'

export const webhookOptions: WebhooksOptions = {
  store: drizzleWebhookStore(db, {
    endpoints: webhookEndpointRows,
    deliveries: webhookDeliveryRows,
  }),
  // The events your customers can receive. Each `emit` of one goes to the endpoints of the tenant
  // it happened in. Without tenants, say whose it is:
  //   webhookEvent(LoanCreated, { owner: (loan) => loan.memberId })
  events: [],
}

// To let customers manage their endpoints over HTTP, add this to src/app.ts after the plugin:
//   .use(webhookRoutes('/webhooks', { role: 'admin' }))
