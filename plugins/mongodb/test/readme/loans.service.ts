import { emit, errors, event, routes, t, transaction } from 'temenos'
import { books, loans } from './books.collection'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.String() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: string) =>
    transaction(async () => {
      const book = await books.findOneAndUpdate(
        { _id: bookId, available: true },
        { $set: { available: false } },
      )
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const { insertedId } = await loans.insertOne({ memberId, bookId })
      emit(LoanOpened, { loanId: String(insertedId) }) // delivered after the commit
      return { id: String(insertedId) }
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.String() }),
  })
  .post(
    '/books',
    async ({ body }) => ({
      id: (await books.insertOne({ _id: body.isbn, title: body.title, available: true }))
        .insertedId,
    }),
    { body: t.Object({ title: t.String(), isbn: t.String() }) },
  )
