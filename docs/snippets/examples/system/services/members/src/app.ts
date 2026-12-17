// #region app
// services/members/src/app.ts
import { brokerPostgres } from '@temenosjs/broker-postgres'
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import './auth/user'
import { env } from './config/env'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'
import { fineRoutes } from './modules/fines/fines.routes'
import { chargeLateFine } from './modules/fines/fines.service'
import { memberInternalRoutes, memberRoutes } from './modules/members/members.routes'

export const app = createApp({ service: { name: 'members' }, docs: { title: 'Members' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))
  // signs tokens and publishes the public key at /.well-known/jwks.json
  .use(jwt({ privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' }))
  .use(memberRoutes)
  .use(memberInternalRoutes)
  .use(fineRoutes)
  .use(chargeLateFine)

export type App = typeof app
// #endregion app
