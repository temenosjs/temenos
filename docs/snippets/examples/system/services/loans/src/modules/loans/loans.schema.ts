// services/loans/src/modules/loans/loans.schema.ts
import { date, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'

// the book and member ids belong to other services: no foreign keys across databases
export const loans = pgTable('loans', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull(),
  bookId: uuid('book_id').notNull(),
  dueOn: date('due_on').notNull(),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
})

export const Loan = t.Object({
  id: t.String(),
  bookId: t.String(),
  title: t.Nullable(t.String()), // null until the catalog's BookAdded has arrived
  dueOn: t.String(),
  returnedAt: t.Nullable(t.Date()),
})

export const Borrowing = t.Object({
  id: t.String(),
  status: t.Union([t.Literal('pending'), t.Literal('lent'), t.Literal('refused')]),
  loanId: t.Nullable(t.String()),
  reason: t.Nullable(t.String()),
})

export const LoanError = errors({
  NOT_FOUND: [404, 'No such loan'],
  ALREADY_RETURNED: [409, 'This loan was already returned'],
})

export const LOAN_DAYS = 14
export const FINE_PER_DAY = 50 // cents
