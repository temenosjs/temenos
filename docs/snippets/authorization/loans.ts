import { createApp, ForbiddenException, NotFoundException, routes, t } from 'temenos'

type Loan = { id: number; memberId: string; bookId: string }
const loans: Loan[] = [
  { id: 1, memberId: 'member-1', bookId: 'b1' },
  { id: 2, memberId: 'member-2', bookId: 'b2' },
]

// #region service
// Ownership is a plain check in the service: it runs for every caller, HTTP or not.
export const loanService = {
  get(id: number, user: { id: string; role?: string }): Loan {
    const loan = loans.find((l) => l.id === id)
    if (!loan) throw new NotFoundException(`Loan ${id} not found`)
    if (loan.memberId !== user.id && user.role !== 'admin') throw new ForbiddenException()
    return loan
  },
  all: () => loans,
}
// #endregion service

// #region routes
const Loan = t.Object({ id: t.Number(), memberId: t.String(), bookId: t.String() })

export const loanRoutes = routes('/loans', { tag: 'Loans' })
  // any logged-in user, but only their own loan (or an admin)
  .get('/:id', ({ params, user }) => loanService.get(params.id, user), {
    params: t.Object({ id: t.Numeric() }),
    response: Loan,
  })
  // a role: members get 403
  .get('/', () => loanService.all(), { role: 'admin', response: t.Array(Loan) })
// #endregion routes

export const app = createApp().use(loanRoutes)
