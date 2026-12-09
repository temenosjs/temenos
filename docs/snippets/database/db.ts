import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { database } from 'temenos'

// #region db
export const books = pgTable('guide_books', {
  id: integer('id').primaryKey(),
  title: text('title').notNull(),
})

const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:54329/temenos_test',
)

// Wrap the Drizzle client once. Everywhere else, import `db` and write normal Drizzle.
export const db = database(drizzle({ client }))
// #endregion db

export { client }
