import { timestamps } from '@temenosjs/drizzle/sqlite/columns'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// The table. Add your columns here; `resource()` builds the routes and their schemas from it.
export const {{camel}} = sqliteTable('{{table}}', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  ...timestamps(),
})
