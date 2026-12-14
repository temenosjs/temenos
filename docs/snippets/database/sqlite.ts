import { Database } from 'bun:sqlite'
import { drizzle, filesTable, outboxTable } from '@temenosjs/drizzle/sqlite'
import { timestamps } from '@temenosjs/drizzle/sqlite/columns'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sqlite'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createApp, database } from 'temenos'

// #region schema
export const books = sqliteTable('guide_sqlite_books', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  ...timestamps(),
})
export const outboxEvents = outboxTable()
export const files = filesTable()
// #endregion schema

// #region db
// src/database/db.ts (for libsql / Turso: `drizzle` from 'drizzle-orm/libsql' and createClient({ url }))
const sqlite = new Database(process.env.DATABASE_PATH ?? ':memory:')
export const db = database(drizzleClient(sqlite, { schema: { books } }))

// src/app.ts: the plugin comes from the `/sqlite` entry point, everything else is unchanged
export const app = createApp().use(drizzle(db, { outbox: outboxEvents, files }))
// #endregion db
