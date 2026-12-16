import { routes, t } from 'temenos'
import { Loan, LoanError } from './loans.schema'
import { loansService } from './loans.service'

export const loansRoutes = routes('/loans', { tag: 'Loans', errors: LoanError })
  .post('/', ({ user, body }) => loansService.borrow(user, body.bookId), {
    body: t.Object({ bookId: t.Integer() }),
    response: Loan,
  })
  // #region route
  .get('/popular', () => loansService.popular(), {
    public: true,
    response: t.Array(t.Object({ bookId: t.Integer(), title: t.String(), loans: t.Integer() })),
  })
// #endregion route
