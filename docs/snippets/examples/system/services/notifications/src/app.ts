// #region app
// services/notifications/src/app.ts: a service with no routes, only listeners
import { brokerPostgres } from '@temenosjs/broker-postgres'
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import { env } from './config/env'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'
import { contactsCopy, lateReturnNotice, loanOpenedNotice } from './modules/notices/notices.service'

export const app = createApp({ service: { name: 'notifications' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))
  .use(contactsCopy)
  .use(loanOpenedNotice)
  .use(lateReturnNotice)

export type App = typeof app
// #endregion app
