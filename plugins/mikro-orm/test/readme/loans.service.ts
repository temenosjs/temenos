import { LockMode } from '@mikro-orm/postgresql'
import { emit, errors, event, routes, t, transaction } from 'temenos'
import { orm } from './db'
import { Book, Loan } from './entities'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      // locked, so two members cannot both find it available
      const lockMode = LockMode.PESSIMISTIC_WRITE
      const book = await orm.em.findOne(Book, { id: bookId }, { lockMode })
      if (!book?.available) throw LoanError.NOT_AVAILABLE() // nothing is written

      book.available = false
      const loan = orm.em.create(Loan, { memberId, book })
      await orm.em.flush() // writes both, and gives the loan its id
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id }
    }),
}
// #endregion service

// #region flush
export const bookService = {
  async add(input: { title: string; isbn: string }) {
    const book = orm.em.create(Book, input)
    await orm.em.flush()
    return { id: book.id }
  },
}
// #endregion flush

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Number() }),
  })
  .post('/books', ({ body }) => bookService.add(body), {
    body: t.Object({ title: t.String(), isbn: t.String() }),
  })
