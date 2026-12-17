// services/notifications/src/modules/notices/notices.schema.ts
import { pgTable, text } from 'drizzle-orm/pg-core'

// who to write to: a copy of the members service's data, filled from MemberJoined
export const contacts = pgTable('contacts', {
  memberId: text('member_id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
})
