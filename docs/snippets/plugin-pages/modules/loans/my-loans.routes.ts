import { routes } from 'temenos'

const loanService = {
  listFor: async (memberId: string) => [{ memberId, title: 'Dune' }],
  listAll: async () => [{ memberId: 'someone', title: 'Dune' }],
}

// #region routes
// src/modules/loans/loans.routes.ts
export const loanRoutes = routes('/loans')
  .get('/', ({ user }) => loanService.listFor(user.id)) // signed in, or 401
  .get('/all', () => loanService.listAll(), { role: 'admin' }) // an admin, or 403
// #endregion routes
