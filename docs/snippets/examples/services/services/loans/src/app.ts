import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import { env } from './config/env'
import { db } from './database/db'
import { loansRoutes } from './modules/loans/loans.routes'

export const app = createApp({ service: { name: 'loans' }, docs: { title: 'Loans' } })
  .use(drizzle(db))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(loansRoutes)

export type App = typeof app
