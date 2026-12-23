import { emit, errors, event, routes, t, transaction } from 'temenos'
import { db } from './db'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const book = await db
        .updateTable('books')
        .set({ available: false })
        .where('id', '=', bookId)
        .where('available', '=', true)
        .returning('id')
        .executeTakeFirst()
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await db
        .insertInto('loans')
        .values({ member_id: memberId, book_id: bookId })
        .returning('id')
        .executeTakeFirstOrThrow()
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Number() }),
  })
  .post(
    '/books',
    ({ body }) => db.insertInto('books').values(body).returning('id').executeTakeFirstOrThrow(),
    { body: t.Object({ title: t.String(), isbn: t.String() }) },
  )
