import { and, count, desc, eq, gte, isNull } from 'drizzle-orm'
import { cache, emit, mail, NotFoundException, on, type Static, transaction } from 'temenos'
import { books } from '../../../../library/src/modules/books/books.schema'
import { db } from '../../database/db'
import { LoanConfirmation } from './loans.mail'
import { type Loan, LoanCreated, LoanError, loans } from './loans.schema'

const MAX_LOANS = 3
const LOAN_DAYS = 14
const open = isNull(loans.returnedAt)

function toLoan(row: typeof loans.$inferSelect): Static<typeof Loan> {
  return { id: row.id, bookId: row.bookId, dueOn: row.dueOn, returned: row.returnedAt !== null }
}

export const loansService = {
  borrow(member: { id: string; email?: string }, bookId: number) {
    return transaction(async () => {
      const [book] = await db.select().from(books).where(eq(books.id, bookId)).for('update')
      if (!book) throw new NotFoundException(`Book ${bookId} not found`)
      const [mine] = await db
        .select({ n: count() })
        .from(loans)
        .where(and(eq(loans.memberId, member.id), open))
      if ((mine?.n ?? 0) >= MAX_LOANS) throw LoanError.LIMIT_REACHED()
      const [out] = await db
        .select({ n: count() })
        .from(loans)
        .where(and(eq(loans.bookId, bookId), open))
      if ((out?.n ?? 0) >= book.copies) throw LoanError.NO_COPY_LEFT()

      const dueOn = new Date(Date.now() + LOAN_DAYS * 86_400_000).toISOString().slice(0, 10)
      const [loan] = await db
        .insert(loans)
        .values({ bookId, memberId: member.id, dueOn })
        .returning()
      const created = toLoan(loan as typeof loans.$inferSelect)
      // #region emit
      // stored in this transaction: no mail for a loan that rolled back
      if (member.email) {
        emit(LoanCreated, { loanId: created.id, title: book.title, dueOn, email: member.email })
      }
      // #endregion emit
      return created
    })
  },

  // #region popular
  // the ten books borrowed most in the last 30 days, worked out at most once every 10 minutes.
  // With @temenosjs/redis every instance shares the one cached answer
  popular() {
    return cache.wrap(
      'books:popular',
      async () => {
        const since = new Date(Date.now() - 30 * 86_400_000)
        return db
          .select({ bookId: books.id, title: books.title, loans: count(loans.id) })
          .from(loans)
          .innerJoin(books, eq(books.id, loans.bookId))
          .where(gte(loans.createdAt, since))
          .groupBy(books.id, books.title)
          .orderBy(desc(count(loans.id)))
          .limit(10)
      },
      { ttl: '10m' },
    )
  },
  // #endregion popular
}

// #region listener
// .use()d in app.ts; named, so a retry skips it once it has finished
export const loansListeners = on(LoanCreated, async function sendConfirmation(loan) {
  // queued: sent by a background job, retried on its own if the provider is down
  await mail.queue({
    to: loan.email,
    template: LoanConfirmation,
    props: { title: loan.title, dueOn: loan.dueOn },
  })
})
// #endregion listener
