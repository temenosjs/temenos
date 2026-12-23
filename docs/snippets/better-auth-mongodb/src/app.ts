import { betterAuth } from '@temenosjs/better-auth'
import { mongodb } from '@temenosjs/mongodb'
import { createApp, routes } from 'temenos'
import { auth } from './auth/auth'
import { db } from './database/db'

const meRoutes = routes('/me').get('/', ({ user }) => ({
  id: user.id,
  role: user.role,
}))

export const app = createApp()
  .use(mongodb(db))
  .use(betterAuth(auth, { dashboard: true }))
  .use(meRoutes)
