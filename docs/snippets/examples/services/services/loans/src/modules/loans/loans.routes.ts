// #region routes
// services/loans/src/modules/loans/loans.routes.ts: unchanged from the single app
import { routes, t } from 'temenos'
import { Loan, LoanError } from './loans.schema'
import { loansService } from './loans.service'

export const loansRoutes = routes('/loans', { tag: 'Loans', errors: LoanError }).post(
  '/',
  ({ user, body }) => loansService.borrow(user.id, body.bookId),
  { body: t.Object({ bookId: t.Integer() }), response: Loan },
)
// #endregion routes
