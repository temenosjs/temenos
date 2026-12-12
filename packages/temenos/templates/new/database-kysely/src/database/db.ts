import { Kysely, PostgresDialect } from 'kysely'
import { Pool } from 'pg'
import { database } from 'temenos'
import { env } from '../config/env'
import type { DB } from './types'

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(
  new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: env.DATABASE_URL }) }) }),
)
