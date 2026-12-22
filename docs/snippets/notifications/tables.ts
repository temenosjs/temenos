import { drizzle } from '@temenosjs/drizzle'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, database, notifications } from 'temenos'
import { LoanDue } from './loans'
import * as schema from './schema'

const url = 'postgres://temenos:temenos@localhost:15429/temenos_test'
const db = database(drizzleClient({ client: new SQL(url) }))

// #region app
// src/app.ts, with `import * as schema from './database/schema'`
export const app = createApp()
  .use(drizzle(db, { notifications: schema }))
  .use(notifications({ types: [LoanDue] }))
// #endregion app
