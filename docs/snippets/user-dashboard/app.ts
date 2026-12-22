import { Database } from 'bun:sqlite'
import { betterAuth } from '@temenosjs/better-auth'
import { betterAuth as createAuth } from 'better-auth'
import { admin } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements, userAc } from 'better-auth/plugins/admin/access'
import { createApp } from 'temenos'

// #region roles
const ac = createAccessControl(defaultStatements)
const roles = {
  admin: adminAc,
  member: userAc,
  // support staff see users and their sessions, nothing more
  support: ac.newRole({ user: ['list', 'get'], session: ['list'] }),
}
// #endregion roles

export const auth = createAuth({
  appName: 'City Library',
  database: new Database(':memory:'),
  secret: 'only-for-this-example-0123456789-0123456789',
  baseURL: 'http://localhost:3000',
  emailAndPassword: { enabled: true },
  user: {
    additionalFields: {
      cardNumber: { type: 'string', required: false },
    },
  },
  plugins: [admin({ ac, roles, defaultRole: 'member' })],
})

const loanService = {
  listFor: async (memberId: string) => [
    { book: 'Middlemarch', dueAt: new Date('2027-01-05'), memberId },
  ],
}

// #region start
export const app = createApp().use(betterAuth(auth, { dashboard: true }))
// #endregion start

// #region options
export const customised = createApp().use(
  betterAuth(auth, {
    dashboard: {
      title: 'City Library',
      prefix: '/staff/users',
      // support staff may look; only admins may change something
      allow: ({ user, action }) =>
        user.role === 'admin' || (user.role === 'support' && action === 'view'),
      // a "Loans" tab on every user, with your own data
      userData: { Loans: (user) => loanService.listFor(user.id) },
    },
  }),
)
// #endregion options
