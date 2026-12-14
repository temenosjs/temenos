import { timestamps } from '@temenosjs/drizzle/mysql/columns'
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'

// The table. Add your columns here; `resource()` builds the routes and their schemas from it.
export const {{camel}} = mysqlTable('{{table}}', {
  id: int('id').autoincrement().primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  ...timestamps(),
})
