// #region head
// src/modules/loans/loans.service.ts: the rules, with no HTTP in sight
import { and, count, eq, isNull } from 'drizzle-orm'
import { NotFoundException, type Static, transaction } from 'temenos'
import { db } from '../../database/db'
import { books } from '../books/books.schema'
import { type Loan, LoanError, loans } from './loans.schema'

const MAX_LOANS = 3
const LOAN_DAYS = 14

const open = isNull(loans.returnedAt)

function toLoan(row: typeof loans.$inferSelect): Static<typeof Loan> {
  return { id: row.id, bookId: row.bookId, dueOn: row.dueOn, returned: row.returnedAt !== null }
}
// #endregion head

export const loansService = {
  // #region borrow
  borrow(memberId: string, bookId: number) {
    return transaction(async () => {
      // lock the book's row: two members asking for the last copy at once queue up here
      const [book] = await db.select().from(books).where(eq(books.id, bookId)).for('update')
      if (!book) throw new NotFoundException(`Book ${bookId} not found`)

      const [mine] = await db
        .select({ n: count() })
        .from(loans)
        .where(and(eq(loans.memberId, memberId), open))
      if ((mine?.n ?? 0) >= MAX_LOANS) throw LoanError.LIMIT_REACHED()

      const [out] = await db
        .select({ n: count() })
        .from(loans)
        .where(and(eq(loans.bookId, bookId), open))
      if ((out?.n ?? 0) >= book.copies) throw LoanError.NO_COPY_LEFT()

      const dueOn = new Date(Date.now() + LOAN_DAYS * 86_400_000).toISOString().slice(0, 10)
      const [loan] = await db.insert(loans).values({ bookId, memberId, dueOn }).returning()
      return toLoan(loan as typeof loans.$inferSelect)
    })
  },
  // #endregion borrow

  // #region others

  async giveBack(memberId: string, loanId: number) {
    const [loan] = await db
      .update(loans)
      .set({ returnedAt: new Date() })
      .where(and(eq(loans.id, loanId), eq(loans.memberId, memberId), open))
      .returning()
    // someone else's loan looks the same as a missing one: no hint that it exists
    if (!loan) throw new NotFoundException(`Loan ${loanId} not found`)
    return toLoan(loan)
  },

  async mine(memberId: string) {
    const rows = await db.select().from(loans).where(eq(loans.memberId, memberId))
    return rows.map(toLoan)
  },
  // #endregion others
}
