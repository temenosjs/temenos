import { betterAuth } from '@temenosjs/better-auth'
import { prisma } from '@temenosjs/prisma'
import { createApp, routes } from 'temenos'
import { auth } from './auth/auth'
import { db, pool } from './database/db'

const meRoutes = routes('/me').get('/', ({ user }) => ({
  id: user.id,
  role: user.role,
}))

export const app = createApp()
  .use(prisma(db, { pool }))
  .use(betterAuth(auth, { dashboard: true }))
  .use(meRoutes)
