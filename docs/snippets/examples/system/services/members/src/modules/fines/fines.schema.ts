// services/members/src/modules/fines/fines.schema.ts
import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'

export const fines = pgTable('fines', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull(),
  loanId: text('loan_id').notNull().unique(), // one fine per loan: a repeated command adds nothing
  amount: integer('amount').notNull(), // in cents
  paidAt: timestamp('paid_at', { withTimezone: true }),
})

export const Fine = t.Object({
  id: t.String(),
  loanId: t.String(),
  amount: t.Integer(),
  paidAt: t.Nullable(t.Date()),
})

export const FineError = errors({ NOT_FOUND: [404, 'No such fine'] })
