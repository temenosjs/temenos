import { timestamps } from '@temenosjs/drizzle/columns'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'

// The table. Add your columns here; `resource()` builds the routes and their schemas from it.
export const {{camel}} = pgTable('{{table}}', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  ...timestamps(),
})
