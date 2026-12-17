// services/loans/src/modules/loans/loans.service.ts
import { ChargeLateFine, LoanOpened, LoanReturned } from '@library/contracts'
import { and, desc, eq } from 'drizzle-orm'
import { emit, send, transaction } from 'temenos'
import { db } from '../../database/db'
import { bookTitleService } from '../books/books.service'
import { FINE_PER_DAY, LOAN_DAYS, LoanError, loans } from './loans.schema'

const DAY = 24 * 60 * 60 * 1000
const today = () => new Date().toISOString().slice(0, 10)

// #region service
export const loanService = {
  // the last step of the borrow saga
  async open(memberId: string, bookId: string) {
    const dueOn = new Date(Date.now() + LOAN_DAYS * DAY).toISOString().slice(0, 10)
    const [loan] = await db.insert(loans).values({ memberId, bookId, dueOn }).returning()
    if (!loan) throw new Error('insert returned no row')
    emit(LoanOpened, { loanId: loan.id, memberId, bookId, dueOn })
    return { loanId: loan.id }
  },

  async listFor(memberId: string) {
    const rows = await db
      .select()
      .from(loans)
      .where(eq(loans.memberId, memberId))
      .orderBy(desc(loans.dueOn))
    // titles come from this service's own copy: no call to the catalog
    const titles = await bookTitleService.titles(rows.map((loan) => loan.bookId))
    return rows.map((loan) => ({ ...loan, title: titles.get(loan.bookId) ?? null }))
  },

  returnLoan(memberId: string, loanId: string) {
    return transaction(async () => {
      const [loan] = await db
        .select()
        .from(loans)
        .where(and(eq(loans.id, loanId), eq(loans.memberId, memberId)))
        .for('update')
      if (!loan) throw LoanError.NOT_FOUND()
      if (loan.returnedAt) throw LoanError.ALREADY_RETURNED()
      await db.update(loans).set({ returnedAt: new Date() }).where(eq(loans.id, loanId))

      const daysLate = Math.max(0, Math.round((Date.parse(today()) - Date.parse(loan.dueOn)) / DAY))
      // both leave after the commit, together with the update, or not at all
      emit(LoanReturned, { loanId, memberId, bookId: loan.bookId, daysLate })
      if (daysLate > 0) send(ChargeLateFine, { memberId, loanId, amount: daysLate * FINE_PER_DAY })
      return { loanId, daysLate }
    })
  },
}
// #endregion service
