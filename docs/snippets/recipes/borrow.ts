import { createApp, errors, routes, t } from 'temenos'

export const LoanError = errors({
  ALREADY_ON_LOAN: [409, 'This book is already on loan'],
})

const onLoan = new Map<string, string>() // bookId -> memberId (a table in a real app)

// #region borrow
// A POST honours `Idempotency-Key` with no option: a retry after a lost connection
// gets the first answer back and the handler does not run again.
export const borrowRoutes = routes('/loans', { errors: LoanError, tag: 'Loans' }).post(
  '/',
  ({ body, user }) => {
    if (onLoan.has(body.bookId)) throw LoanError.ALREADY_ON_LOAN()
    onLoan.set(body.bookId, user.id)
    return { bookId: body.bookId, memberId: user.id }
  },
  { body: t.Object({ bookId: t.String() }) },
)
// #endregion borrow

export const app = createApp().use(borrowRoutes)
export const reset = () => onLoan.clear()
