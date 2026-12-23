// The code in this plugin's README, on Prisma 8 and the tables of prisma8/schema.prisma.
import { createApp, emit, errors, event, routes, t, transaction } from 'temenos'
import { prisma } from '../src'
import { db, pool } from './fixtures/tables8'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.Number() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const book = await db.orm.public.Book.where({ id: bookId, available: true }).updateFirst({
        available: false,
      })
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await db.orm.public.BookLoan.create({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
// #endregion service

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Number() }),
  })
  .post('/books', ({ body }) => db.orm.public.Book.create(body), {
    body: t.Object({ title: t.String(), isbn: t.String() }),
  })

export const appOf = () =>
  // #region app
  createApp()
    .use(prisma(db, { pool, outbox: 'outbox_events' })) // before the modules
    .use(loanRoutes)
// #endregion app

export const slow = () =>
  // #region timeout
  prisma(db, { pool, transaction: { timeout: 20_000 } }) // 20 seconds
// #endregion timeout

/** What sold out last: SQL the ORM has no method for. */
export const longest = (limit: number) => {
  // #region raw
  const statement = db.raw.sql`select title from books order by length(title) desc limit ${limit}`
  return db.query(statement.returnsRow({ title: 'pg/text@1' }).build())
  // #endregion raw
}
