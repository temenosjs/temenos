// What `tmn add kysely` writes to src/database/db.ts, on a schema of its own.
import { Kysely, PostgresDialect } from 'kysely'
import { Pool } from 'pg'
import { database } from 'temenos'
import type { DB } from './types'

export const pool = new Pool({
  connectionString:
    process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
  options: '-c search_path=kysely_readme',
})
export const db = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }))
