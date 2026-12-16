// services/loans/src/modules/loans/loans.service.ts
import { and, count, eq, isNull, sql } from 'drizzle-orm'
import { transaction } from 'temenos'
import { catalog } from '../../clients'
import { db } from '../../database/db'
import { LoanError, loans } from './loans.schema'

const MAX_LOANS = 3
const LOAN_DAYS = 14
const open = isNull(loans.returnedAt)

export const loansService = {
  // #region borrow
  async borrow(memberId: string, bookId: number) {
    // 1. ask the catalog: typed data, typed errors, the member's identity passed along
    const { data: book, error } = await catalog.internal.books({ id: bookId }).stock.get()
    if (error?.status === 404) throw LoanError.BOOK_NOT_FOUND()
    if (error) throw error // the catalog failed or did not answer: 503 for our client

    // 2. the rules, in this service's own database
    return transaction(async () => {
      // the book's row is in another database: lock its id here instead, so two members
      // asking for the last copy still take turns
      await db.execute(sql`select pg_advisory_xact_lock(${bookId})`)
      const [mine] = await db
        .select({ n: count() })
        .from(loans)
        .where(and(eq(loans.memberId, memberId), open))
      if ((mine?.n ?? 0) >= MAX_LOANS) throw LoanError.LIMIT_REACHED()
      const [out] = await db
        .select({ n: count() })
        .from(loans)
        .where(and(eq(loans.bookId, bookId), open))
      if ((out?.n ?? 0) >= book.copies) throw LoanError.NO_COPY_LEFT()

      const dueOn = new Date(Date.now() + LOAN_DAYS * 86_400_000).toISOString().slice(0, 10)
      const [loan] = await db.insert(loans).values({ bookId, memberId, dueOn }).returning()
      return { id: loan?.id ?? 0, bookId, title: book.title, dueOn }
    })
  },
  // #endregion borrow
}
