import { drizzle } from 'drizzle-orm/mysql2'
import { createPool } from 'mysql2/promise'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

// At most 10 connections per instance (instances × the limit must stay below the server's
// max_connections). For a statement timeout set max_execution_time (MySQL) or max_statement_time
// (MariaDB) for the app's user; a statement stopped by it answers 503 DATABASE_TIMEOUT.
const pool = createPool({ uri: env.DATABASE_URL, connectionLimit: 10 })

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(drizzle({ client: pool, schema, mode: 'default' }))
