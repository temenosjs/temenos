import { Auth, type AuthProvider, createApp, currentUser, definePlugin, routes, t } from 'temenos'

// #region augment
// src/auth/auth.ts — say once what a user is, and it is typed everywhere.
// Declare it in one file of your app; every `declare module` merges into the same interface.
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
    email?: string
  }
}
// #endregion augment

const sessions: Record<string, { id: string; role: 'admin' | 'member'; email: string }> = {
  'tok-1': { id: 'u-1', role: 'member', email: 'ann@example.com' },
  'tok-2': { id: 'u-2', role: 'admin', email: 'boss@example.com' },
}

// #region provider
// An auth provider is a plugin that provides the `Auth` contract.
const provider: AuthProvider = {
  getSession(request) {
    const token = request.headers.get('authorization')?.replace('Bearer ', '')
    const user = token ? sessions[token] : undefined
    return user ? { user, session: { token } } : null
  },
  cookieBased: false,
}

export const tokenAuth = definePlugin({
  name: 'token-auth',
  provides: Auth,
  setup: ({ provide }) => provide(Auth, provider),
  // a provider serves its own routes here, not through the contract
  routes: () =>
    routes('/auth', { public: true }).post('/login', ({ body }) => ({ token: body.email }), {
      body: t.Object({ email: t.String() }),
    }),
})
// #endregion provider

// #region use
export const memberRoutes = routes('/members')
  .get('/me', ({ user }) => ({ id: user.id, email: user.email ?? null }))
  .get('/admin', () => ({ ok: true }), { role: 'admin' })
  .get('/public', () => ({ who: currentUser()?.email ?? null }), { public: true })
// #endregion use

export const app = createApp().use(tokenAuth()).use(memberRoutes)
