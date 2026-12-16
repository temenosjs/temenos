// #region schema
// src/modules/fines/fines.schema.ts
import { timestamps } from '@temenosjs/drizzle/columns'
import { integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'
import { loans } from '../loans/loans.schema'

export const fines = pgTable('fines', {
  id: serial('id').primaryKey(),
  // one fine per late loan: running the daily job twice cannot fine twice
  loanId: integer('loan_id')
    .notNull()
    .unique()
    .references(() => loans.id),
  memberId: text('member_id').notNull(),
  amount: integer('amount').notNull(), // paise: 5000 is ₹50.00
  paidAt: timestamp('paid_at', { withTimezone: true }),
  ...timestamps(),
})

export const Fine = t.Object({
  id: t.Integer(),
  loanId: t.Integer(),
  amount: t.Integer(),
  paid: t.Boolean(),
})

export const FineError = errors({ ALREADY_PAID: [409, 'This fine is already paid'] })
// #endregion schema
