import { emit, errors, event, routes, t, transaction } from 'temenos'
import { db } from './db'
import { BookEntity, LoanEntity } from './entities'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
const books = db.getRepository(BookEntity)
const loans = db.getRepository(LoanEntity)

export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const taken = await books.update({ id: bookId, available: true }, { available: false })
      if (taken.affected !== 1) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await loans.save({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id }
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Number() }),
  })
  .post('/books', async ({ body }) => ({ id: (await books.save(body)).id }), {
    body: t.Object({ title: t.String(), isbn: t.String() }),
  })
