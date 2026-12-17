import { createApp, requireTenant, routes, t, tenantFromUser } from 'temenos'

const books = [
  { id: 1, branch: 'kochi', title: 'Malgudi Days' },
  { id: 2, branch: 'pune', title: 'The Guide' },
] // a table with a tenant_id column (and row-level security) in a real app

// #region branches
// auth/user.ts: the login carries the member's branch
declare module 'temenos' {
  interface AuthUser {
    branch?: string
  }
}

// app.ts: each member belongs to one branch, read from their login
export const app = createApp({ tenant: tenantFromUser('branch') }).use(
  // books.routes.ts: every query is limited to the caller's branch
  routes('/books').get(
    '/',
    () => books.filter((b) => b.branch === requireTenant()).map(({ id, title }) => ({ id, title })),
    { response: t.Array(t.Object({ id: t.Number(), title: t.String() })) },
  ),
)
// #endregion branches
