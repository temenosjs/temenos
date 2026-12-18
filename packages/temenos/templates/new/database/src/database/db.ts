import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

// Production limits: at most 10 connections per instance (instances × max must stay below the
// database's max_connections), no statement runs past 30 s, and a transaction left idle is ended
// after 60 s. A statement stopped by the timeout answers 503 DATABASE_TIMEOUT. Long migrations
// run through drizzle-kit, on their own connection, so the timeout does not stop them.
const client = new SQL({
  url: env.DATABASE_URL,
  max: 10,
  connection: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
})

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(drizzle({ client, schema }))
