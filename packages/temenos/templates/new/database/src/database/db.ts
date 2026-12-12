import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(drizzle({ client: new SQL(env.DATABASE_URL), schema }))
