import { type WebhooksOptions, webhookEvent } from '@temenosjs/webhooks'
import {
  drizzleWebhookStore,
  webhookDeliveryTable,
  webhookEndpointTable,
} from '@temenosjs/webhooks/drizzle'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { FinePaid, LoanCreated } from './app'

const db = drizzleClient(new SQL('postgres://localhost/library'))

// #region tables
export const webhookEndpointRows = webhookEndpointTable()
export const webhookDeliveryRows = webhookDeliveryTable()
// #endregion tables

// #region options
export const webhookOptions: WebhooksOptions = {
  store: drizzleWebhookStore(db, {
    endpoints: webhookEndpointRows,
    deliveries: webhookDeliveryRows,
  }),
  events: [
    LoanCreated, // sent as it is
    webhookEvent(FinePaid, {
      description: 'A member paid a fine',
      // leaves `gatewayRef`, which is nobody else's business, out
      data: ({ fineId, memberId, amount }) => ({ fineId, memberId, amount }),
    }),
  ],
}
// #endregion options
