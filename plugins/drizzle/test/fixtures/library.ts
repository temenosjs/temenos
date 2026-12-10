// A small library app written the way a user would: db.ts, schema, services, routes, app.
import { SQL } from 'bun'
import { and, count, eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, errors, routes, t, transaction } from 'temenos'
import { drizzle } from '../../src'

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:54329/temenos_test'

// src/database/db.ts
export const client = new SQL(TEST_DATABASE_URL)
export const db = database(drizzleClient({ client }))

// src/modules/loans/loan.schema.ts
export const books = pgTable('tx_books', {
  id: integer('id').primaryKey(),
  title: text('title').notNull(),
  available: boolean('available').notNull().default(true),
})
export const loans = pgTable('tx_loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  bookId: integer('book_id').notNull(),
})
export const fines = pgTable('tx_fines', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  amount: integer('amount').notNull(),
})

export const LoanError = errors({
  NOT_AVAILABLE: [409, 'This book is already on loan'],
  LIMIT_REACHED: [409, 'Members can borrow up to 3 books'],
})
export const FineError = errors({
  TOO_HIGH: [422, 'A fine above 500 needs a librarian'],
})

// src/modules/fines/fine.service.ts
export const fineService = {
  /** Its own transaction: a savepoint when called inside another one. */
  charge(memberId: string, amount: number) {
    return transaction(async () => {
      await db.insert(fines).values({ memberId, amount })
      if (amount > 500) throw FineError.TOO_HIGH()
    })
  },
}

// src/modules/loans/loan.service.ts
export const loanService = {
  borrow(memberId: string, bookId: number) {
    return transaction(async () => {
      const [book] = await db
        .update(books)
        .set({ available: false })
        .where(and(eq(books.id, bookId), eq(books.available, true)))
        .returning()
      if (!book) throw LoanError.NOT_AVAILABLE()
      const [loan] = await db.insert(loans).values({ memberId, bookId }).returning()
      const [held] = await db.select({ n: count() }).from(loans).where(eq(loans.memberId, memberId))
      // checked after the writes on purpose: throwing must undo both of them
      if ((held?.n ?? 0) > 3) throw LoanError.LIMIT_REACHED()
      return loan
    })
  },

  giveBack(memberId: string, loanId: number, lateDays: number) {
    return transaction(async () => {
      const [loan] = await db
        .delete(loans)
        .where(and(eq(loans.id, loanId), eq(loans.memberId, memberId)))
        .returning()
      if (!loan) return { returned: false, fined: false }
      await db.update(books).set({ available: true }).where(eq(books.id, loan.bookId))
      if (lateDays === 0) return { returned: true, fined: false }
      // a fine that cannot be charged must not block the return
      const fined = await fineService.charge(memberId, lateDays * 50).then(
        () => true,
        () => false,
      )
      return { returned: true, fined }
    })
  },
}

// src/modules/loans/loan.routes.ts
export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ user, body }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Integer() }),
  })
  .post(
    '/:id/return',
    ({ user, params, body }) => loanService.giveBack(user.id, params.id, body.lateDays),
    {
      params: t.Object({ id: t.Numeric() }),
      body: t.Object({ lateDays: t.Integer({ minimum: 0 }) }),
    },
  )

// src/app.ts
export const app = createApp().use(drizzle(db)).use(loanRoutes)

export async function resetTables(): Promise<void> {
  await client`drop table if exists tx_books, tx_loans, tx_fines`
  await client`create table tx_books (id integer primary key, title text not null, available boolean not null default true)`
  await client`create table tx_loans (id serial primary key, member_id text not null, book_id integer not null)`
  await client`create table tx_fines (id serial primary key, member_id text not null, amount integer not null)`
  await client`insert into tx_books (id, title) values (1, 'Emma'), (2, 'Walden'), (3, 'Dune'), (4, 'Ulysses'), (5, 'Beloved')`
}
