import { timestamps, version } from '@temenosjs/drizzle/columns'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'

// `tmn gen resource members`, plus version(): a PATCH from a stale copy must answer 409 STALE_VERSION.
export const members = pgTable('members', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  ...timestamps(),
  ...version(),
})
