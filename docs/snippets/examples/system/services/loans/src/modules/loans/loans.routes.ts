// services/loans/src/modules/loans/loans.routes.ts
import { routes, t } from 'temenos'
import { BorrowBook } from './borrow.saga'
import { Borrowing, Loan, LoanError } from './loans.schema'
import { loanService } from './loans.service'

// why a borrowing was refused, in words for the member
function reasonOf(error: string | null) {
  if (error?.startsWith('reserve-copy:')) return 'Every copy is lent out' // NoCopyLeft arrived
  return error?.replace(/^check-member: /, '') ?? 'It took too long, please try again'
}

// #region routes
export const loanRoutes = routes('/loans', { errors: LoanError })
  .get('/', ({ user }) => loanService.listFor(user.id), { response: t.Array(Loan) })
  // borrowing takes a moment (three services), so it starts the saga and answers at once
  .post(
    '/',
    async ({ user, body, set }) => {
      const id = await BorrowBook.start({ memberId: user.id, bookId: body.bookId })
      set.status = 202
      return { id, status: 'pending' as const, loanId: null, reason: null }
    },
    { body: t.Object({ bookId: t.String({ format: 'uuid' }) }), response: { 202: Borrowing } },
  )
  // the app asks until the answer is 'lent' or 'refused'
  .get(
    '/borrowing/:id',
    async ({ user, params }) => {
      const run = await BorrowBook.status(params.id)
      if (!run || (run.input as { memberId: string }).memberId !== user.id) {
        throw LoanError.NOT_FOUND()
      }
      const opened = run.results['open-loan'] as { loanId: string } | undefined
      const status =
        run.status === 'done' ? 'lent' : run.status === 'compensated' ? 'refused' : 'pending'
      const reason = status === 'refused' ? reasonOf(run.error) : null
      return { id: run.id, status, loanId: opened?.loanId ?? null, reason }
    },
    { response: Borrowing },
  )
  .post('/:id/return', ({ user, params }) => loanService.returnLoan(user.id, params.id), {
    params: t.Object({ id: t.String({ format: 'uuid' }) }),
    response: t.Object({ loanId: t.String(), daysLate: t.Integer() }),
  })
// #endregion routes
