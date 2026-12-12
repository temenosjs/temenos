import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

// `database()` makes every query join the open `transaction()` automatically.
// DATABASE_URL is a file (`file:./app.db`) or `:memory:`. For libsql / Turso use drizzle-orm/libsql instead.
export const db = database(drizzle(new Database(env.DATABASE_URL.replace(/^file:/, '')), { schema }))
