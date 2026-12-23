import { emit, errors, event, routes, t, transaction } from 'temenos'
import { Book, Loan } from './library.models'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.String() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: string) =>
    transaction(async () => {
      const book = await Book.findOneAndUpdate(
        { _id: bookId, available: true },
        { available: false },
      )
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await Loan.create({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id as string }
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.String() }),
  })
  .post('/books', async ({ body }) => ({ id: (await Book.create(body)).id as string }), {
    body: t.Object({ title: t.String(), isbn: t.String() }),
  })
