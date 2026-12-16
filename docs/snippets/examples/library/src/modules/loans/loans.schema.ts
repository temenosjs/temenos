// #region table
// src/modules/loans/loans.schema.ts
import { timestamps } from '@temenosjs/drizzle/columns'
import { date, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'
import { books } from '../books/books.schema'

export const loans = pgTable('loans', {
  id: serial('id').primaryKey(),
  bookId: integer('book_id')
    .notNull()
    .references(() => books.id),
  memberId: text('member_id').notNull(),
  dueOn: date('due_on').notNull(),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
  ...timestamps(),
})
// #endregion table

// #region api
// What the API sends back for one loan
export const Loan = t.Object({
  id: t.Integer(),
  bookId: t.Integer(),
  dueOn: t.String({ format: 'date' }),
  returned: t.Boolean(),
})

// The rules a client can run into, each with its own code
export const LoanError = errors({
  NO_COPY_LEFT: [409, 'Every copy of this book is on loan'],
  LIMIT_REACHED: [409, 'A member can borrow at most 3 books at a time'],
})
// #endregion api
