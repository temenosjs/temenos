import { drizzle } from '@temenosjs/drizzle'
import { SQL } from 'bun'
import { and, eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, errors, routes, t, transaction } from 'temenos'

export const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
export const db = database(drizzleClient({ client }))

export const books = pgTable('guide_tx_books', {
  id: integer('id').primaryKey(),
  available: boolean('available').notNull().default(true),
})
export const loans = pgTable('guide_tx_loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  bookId: integer('book_id').notNull(),
})
export const fines = pgTable('guide_tx_fines', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  amount: integer('amount').notNull(),
})

export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })
export const FineError = errors({ TOO_HIGH: [422, 'A fine above 500 needs a librarian'] })

// #region service
export const fineService = {
  charge(memberId: string, amount: number) {
    return transaction(async () => {
      await db.insert(fines).values({ memberId, amount })
      if (amount > 500) throw FineError.TOO_HIGH() // undoes this insert only
    })
  },
}

export const loanService = {
  borrow(memberId: string, bookId: number) {
    return transaction(async () => {
      const [book] = await db
        .update(books)
        .set({ available: false })
        .where(and(eq(books.id, bookId), eq(books.available, true)))
        .returning()
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written
      const [loan] = await db.insert(loans).values({ memberId, bookId }).returning()
      return loan
    })
  },

  giveBack(loanId: number, lateDays: number) {
    return transaction(async () => {
      const [loan] = await db.delete(loans).where(eq(loans.id, loanId)).returning()
      if (!loan) return { returned: false }
      await db.update(books).set({ available: true }).where(eq(books.id, loan.bookId))
      // nested: a savepoint. If the fine fails, the return still commits.
      const fined = await fineService.charge(loan.memberId, lateDays * 50).then(
        () => true,
        () => false,
      )
      return { returned: true, fined }
    })
  },
}
// #endregion service

// #region app
export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ user, body }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Integer() }),
  })
  .post('/:id/return', ({ params, body }) => loanService.giveBack(params.id, body.lateDays), {
    params: t.Object({ id: t.Numeric() }),
    body: t.Object({ lateDays: t.Integer({ minimum: 0 }) }),
  })

// app.ts: connect the database before the modules that use it
export const app = createApp().use(drizzle(db)).use(loanRoutes)
// #endregion app
