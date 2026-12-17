// #region db
// src/database/db.ts: written by `tmn add drizzle`
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

export const db = database(drizzle({ client: new SQL(env.DATABASE_URL, { max: 4 }), schema }))
// #endregion db
