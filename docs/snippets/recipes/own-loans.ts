import { type AuthUser, createApp, NotFoundException, routes, t } from 'temenos'

type Loan = { id: number; memberId: string; title: string }
const loans: Loan[] = [
  { id: 1, memberId: 'asha', title: 'Malgudi Days' },
  { id: 2, memberId: 'ravi', title: 'The Guide' },
] // a table in a real app

// #region own
// loans.service.ts: the rule lives in the service, so a job or a script gets it too
export const loanService = {
  mine: (user: AuthUser) => loans.filter((l) => l.memberId === user.id),

  get(id: number, user: AuthUser) {
    const loan = loans.find((l) => l.id === id)
    // someone else's loan answers like a missing one: no hint that it exists
    if (!loan || (loan.memberId !== user.id && user.role !== 'admin'))
      throw new NotFoundException(`Loan ${id} not found`)
    return loan
  },
}

const Loan = t.Object({ id: t.Number(), memberId: t.String(), title: t.String() })

export const loanRoutes = routes('/loans', { tag: 'Loans' })
  .get('/', ({ user }) => loanService.mine(user), { response: t.Array(Loan) })
  .get('/:id', ({ params, user }) => loanService.get(params.id, user), {
    params: t.Object({ id: t.Numeric() }),
    response: Loan,
  })
// #endregion own

export const app = createApp().use(loanRoutes)
