import { drizzle } from 'drizzle-orm/mysql2'
import { createPool } from 'mysql2/promise'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(
  drizzle({ client: createPool(env.DATABASE_URL), schema, mode: 'default' }),
)
