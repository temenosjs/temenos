import { emit, errors, event, routes, t, transaction } from 'temenos'
import { Book, Loan } from './books.model'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const where = { id: bookId, available: true }
      const [taken] = await Book.update({ available: false }, { where })
      if (taken !== 1) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await Loan.create({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id }
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Number() }),
  })
  .post('/books', async ({ body }) => ({ id: (await Book.create(body)).id }), {
    body: t.Object({ title: t.String(), isbn: t.String() }),
  })
