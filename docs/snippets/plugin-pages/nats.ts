import { drizzle } from '@temenosjs/drizzle'

// #region app
// services/loans/src/app.ts
import { nats } from '@temenosjs/nats'
import { createApp } from 'temenos'
import { loanRoutes } from '../microservices/messaging'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'

export const app = createApp({ service: { name: 'loans' } }) // the name other services know it by
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(nats()) // NATS_URL
  .use(loanRoutes)
// #endregion app
