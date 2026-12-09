import { createApp, errors, routes, t } from 'temenos'

export const LoanError = errors({
  LIMIT_REACHED: [409, 'You can borrow at most 3 books'],
})

const Loan = t.Object({ id: t.Number(), bookId: t.String() })

// #region module
export const loanRoutes = routes('/loans', { errors: LoanError, tag: 'Loans' })
  .get('/', () => [{ id: 1, bookId: 'b1' }], { response: t.Array(Loan) })
  .get('/catalog', () => [{ id: 7, bookId: 'b9' }], {
    public: true, // no login needed
    cache: { maxAge: '1m' }, // Cache-Control, ETag and 304
    response: t.Array(Loan),
  })
  .delete('/:id', () => undefined, { role: 'admin', timeout: '10s' })
// #endregion module

// #region app
export const app = createApp().use(loanRoutes)
export type App = typeof app
// #endregion app
