import { createApp } from 'temenos'
// @if database=postgres
import { drizzle } from '@temenosjs/drizzle'
// @end
// @if database=mysql
import { drizzle } from '@temenosjs/drizzle/mysql'
// @end
// @if database=sqlite
import { drizzle } from '@temenosjs/drizzle/sqlite'
// @end
// @if auth=better-auth
import { betterAuth } from '@temenosjs/better-auth'
// @end
// @if auth=jwt
import { jwt } from '@temenosjs/jwt'
// @end
// @if queue=pg-boss
import { pgBoss } from '@temenosjs/pg-boss'
// @end
// @if queue=bullmq
import { bullmq } from '@temenosjs/bullmq'
// @end
// @if cache=redis
import { redis } from '@temenosjs/redis'
// @end
// @if mail=resend
import { resend } from '@temenosjs/resend'
// @end
// @if auth=better-auth
import { auth } from './auth/auth'
// @end
// @if auth=jwt
import './auth/user'
// @end
import { env } from './config/env'
// @if sql=yes
import { db } from './database/db'
// @end
// @if sql=yes
// @if service=yes
import { inboxMessages, outboxEvents, sagaRuns } from './database/schema'
// @end
// @end

// Plugins go first, then your modules (`tmn gen module <name>` adds them below).
export const app = createApp({
  // @if service=yes
  service: { name: '{{name}}' },
  // @end
  // @if docs=no
  docs: { enabled: false },
  // @else
  docs: { title: '{{title}}' },
  // @end
})
  // @if sql=yes
  // @if service=yes
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages, sagas: sagaRuns }))
  // @else
  .use(drizzle(db))
  // @end
  // @end
  // @if auth=better-auth
  .use(betterAuth(auth))
  // @end
  // @if auth=jwt
  .use(jwt({ secret: env.JWT_SECRET }))
  // @end
  // @if queue=pg-boss
  .use(pgBoss({ url: env.DATABASE_URL }))
  // @end
  // @if queue=bullmq
  .use(bullmq())
  // @end
  // @if cache=redis
  .use(redis({ optional: true }))
  // @end
  // @if mail=resend
  .use(resend({ from: env.MAIL_FROM }))
  // @end

// The type the frontend imports for a typed client.
export type App = typeof app
