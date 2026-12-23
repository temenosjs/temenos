import { and, eq } from 'drizzle-orm'
import { emit, errors, event, routes, t, transaction } from 'temenos'
import { db } from '../../database/db'
import { books, loans } from '../../database/schema'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const [book] = await db
        .update(books)
        .set({ available: false })
        .where(and(eq(books.id, bookId), eq(books.available, true)))
        .returning()
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const [loan] = await db.insert(loans).values({ memberId, bookId }).returning()
      if (loan) emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError }).post(
  '/',
  ({ body, user }) => loanService.borrow(user.id, body.bookId),
  { body: t.Object({ bookId: t.Number() }) },
)
export const bookRoutes = routes('/books').post(
  '/',
  async ({ body }) => {
    const [book] = await db.insert(books).values(body).returning()
    return { id: book?.id ?? 0 }
  },
  { body: t.Object({ title: t.String(), isbn: t.String() }) },
)
