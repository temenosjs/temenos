// #region app
// services/catalog/src/app.ts
import { brokerPostgres } from '@temenosjs/broker-postgres'
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import './auth/user'
import { env } from './config/env'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'
import { bookRoutes } from './modules/books/books.routes'
import { releaseCopy, reserveCopy, shelveReturnedCopy } from './modules/books/books.service'

export const app = createApp({ service: { name: 'catalog' }, docs: { title: 'Catalog' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))
  .use(bookRoutes)
  .use(reserveCopy)
  .use(releaseCopy)
  .use(shelveReturnedCopy)

export type App = typeof app
// #endregion app
