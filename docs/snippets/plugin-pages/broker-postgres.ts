// #region app
// services/loans/src/app.ts
import { brokerPostgres } from '@temenosjs/broker-postgres'
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import { loanRoutes } from '../microservices/messaging'
import { env } from './config/env'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'

export const app = createApp({ service: { name: 'loans' } }) // the name other services know it by
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL })) // the same address in every service
  .use(loanRoutes)
// #endregion app
