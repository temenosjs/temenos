import { drizzle, filesTable, outboxTable } from '@temenosjs/drizzle/mysql'
import { timestamps } from '@temenosjs/drizzle/mysql/columns'
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import { drizzle as drizzleClient } from 'drizzle-orm/mysql2'
import { createPool } from 'mysql2/promise'
import { createApp, database } from 'temenos'

// #region schema
export const books = mysqlTable('guide_mysql_books', {
  id: int('id').autoincrement().primaryKey(),
  title: varchar('title', { length: 255 }).notNull(),
  ...timestamps(),
})
export const outboxEvents = outboxTable()
export const files = filesTable()
// #endregion schema

// #region db
// src/database/db.ts
const pool = createPool(
  process.env.DATABASE_URL ?? 'mysql://temenos:temenos@localhost:13069/temenos_test',
)
export const db = database(drizzleClient({ client: pool, schema: { books }, mode: 'default' }))

// src/app.ts: the plugin comes from the `/mysql` entry point, everything else is unchanged
export const app = createApp().use(drizzle(db, { outbox: outboxEvents, files }))
// #endregion db
