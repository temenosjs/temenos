import { createApp } from 'temenos'
// @if database=postgres
import { drizzle } from '@temenos/drizzle'
// @end
// @if database=mysql
import { drizzle } from '@temenos/drizzle/mysql'
// @end
// @if database=sqlite
import { drizzle } from '@temenos/drizzle/sqlite'
// @end
// @if auth=better-auth
import { betterAuth } from '@temenos/better-auth'
// @end
// @if auth=jwt
import { jwt } from '@temenos/jwt'
// @end
// @if queue=pg-boss
import { pgBoss } from '@temenos/pg-boss'
// @end
// @if queue=bullmq
import { bullmq } from '@temenos/bullmq'
// @end
// @if cache=redis
import { redis } from '@temenos/redis'
// @end
// @if mail=resend
import { resend } from '@temenos/resend'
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

// Plugins go first, then your modules (`tmn gen module <name>` adds them below).
export const app = createApp({
  // @if docs=no
  docs: { enabled: false },
  // @else
  docs: { title: '{{title}}' },
  // @end
})
  // @if sql=yes
  .use(drizzle(db))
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
