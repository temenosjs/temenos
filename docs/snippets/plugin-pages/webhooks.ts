import { drizzle } from '@temenosjs/drizzle'
import { webhookRoutes, webhooks } from '@temenosjs/webhooks'
import { createApp, tenantFromSubdomain } from 'temenos'
import { loanModule } from '../outgoing-webhooks/app'
import { webhookOptions } from '../outgoing-webhooks/store'
import { db } from './database/db'
import { outboxEvents } from './database/schema'

// #region app
// src/app.ts
export const app = createApp({ tenant: tenantFromSubdomain({ base: 'library.example' }) })
  .use(drizzle(db, { outbox: outboxEvents })) // an event is safe once the loan is saved
  .use(webhooks(webhookOptions))
  .use(webhookRoutes('/webhooks', { role: 'admin' })) // customers manage their own endpoints
  .use(loanModule)
// #endregion app
