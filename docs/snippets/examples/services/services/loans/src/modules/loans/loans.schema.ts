// #region schema
// services/loans/src/modules/loans/loans.schema.ts
import { timestamps } from '@temenosjs/drizzle/columns'
import { date, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'

export const loans = pgTable('loans', {
  id: serial('id').primaryKey(),
  // the book lives in another service's database: an id, with no foreign key
  bookId: integer('book_id').notNull(),
  memberId: text('member_id').notNull(),
  dueOn: date('due_on').notNull(),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
  ...timestamps(),
})

export const Loan = t.Object({
  id: t.Integer(),
  bookId: t.Integer(),
  title: t.String(),
  dueOn: t.String({ format: 'date' }),
})

export const LoanError = errors({
  BOOK_NOT_FOUND: [404, 'No such book in the catalogue'],
  NO_COPY_LEFT: [409, 'Every copy of this book is on loan'],
  LIMIT_REACHED: [409, 'A member can borrow at most 3 books at a time'],
})
// #endregion schema
