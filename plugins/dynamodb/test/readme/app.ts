import { createApp } from 'temenos'
import { dynamodb } from '../../src'
import { db } from './db'
import { loanRoutes } from './loans.service'

// #region app
// src/app.ts
export const app = createApp()
  .use(dynamodb(db, { table: 'temenos' })) // before the modules
  .use(loanRoutes)
// #endregion app
