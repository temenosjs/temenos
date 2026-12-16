// #region routes
// src/modules/loans/loans.routes.ts
import { routes, t } from 'temenos'
import { Loan, LoanError } from './loans.schema'
import { loansService } from './loans.service'

// no `public`: every route here needs a logged-in member
export const loansRoutes = routes('/loans', { tag: 'Loans', errors: LoanError })
  .get('/', ({ user }) => loansService.mine(user.id), { response: t.Array(Loan) })
  .post('/', ({ user, body }) => loansService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.Integer() }),
    response: Loan,
  })
  .post('/:id/return', ({ user, params }) => loansService.giveBack(user.id, params.id), {
    params: t.Object({ id: t.Numeric() }),
    response: Loan,
  })
// #endregion routes
