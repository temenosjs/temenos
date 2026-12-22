import { webhookDeliveryTable, webhookEndpointTable } from '@temenosjs/webhooks/drizzle/mysql'

// Your customers' endpoints (their signing secrets are stored encrypted) and the log of what was sent.
export const webhookEndpointRows = webhookEndpointTable()
export const webhookDeliveryRows = webhookDeliveryTable()
