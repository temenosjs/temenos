// #region db
// src/database/db.ts
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

const client = new SQL(env.DATABASE_URL, { max: 10, connectionTimeout: 5 })
export const db = database(drizzle({ client, schema }))
// #endregion db
