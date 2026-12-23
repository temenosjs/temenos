// The code in this plugin's README, on the fixture's generated client.
import { createApp, emit, errors, event, routes, t, transaction } from 'temenos'
import { prisma } from '../src'
import { db } from './fixtures/library'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const { count } = await db.book.updateMany({
        where: { id: bookId, available: true },
        data: { available: false },
      })
      if (count === 0) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await db.bookLoan.create({ data: { memberId, bookId } })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Number() }),
  })
  .post('/books', ({ body }) => db.book.create({ data: body }), {
    body: t.Object({ title: t.String(), isbn: t.String() }),
  })

export const appOf = () =>
  // #region app
  createApp()
    .use(prisma(db, { outbox: 'outbox_events' })) // before the modules
    .use(loanRoutes)
// #endregion app

export const slow = () =>
  // #region timeout
  prisma(db, { transaction: { timeout: 20_000 } }) // 20 seconds
// #endregion timeout
