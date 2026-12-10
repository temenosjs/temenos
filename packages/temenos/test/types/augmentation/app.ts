// What an app does (DESIGN §12): extend AuthUser once, then `currentUser()` is typed everywhere.
import { currentUser } from 'temenos'

declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
  }
}

const user = currentUser()
export const role: 'admin' | 'member' | undefined = user?.role
// @ts-expect-error the role is a union, not any string
export const wrong: 'librarian' | undefined = user?.role

// `role` route option is checked against the app's own role union
import { routes } from 'temenos'

export const typed = routes('/r')
  .get('/a', () => 1, { role: 'admin' })
  .get('/b', () => 1, { role: ['admin', 'member'] })
  // @ts-expect-error not one of the app's roles
  .get('/c', () => 1, { role: 'librarian' })

// An auth provider's `getSession` returns the app's own augmented user, and may carry the
// provider's session object alongside it (DESIGN §12, ADR-036).
import { Auth, type AuthProvider, type AuthSession, definePlugin } from 'temenos'

const provider: AuthProvider = {
  getSession: () => ({ user: { id: 'u-1', role: 'admin' }, session: { expiresAt: new Date() } }),
  roles: (user) => [user.role],
  cookieBased: true,
}

// @ts-expect-error the role must be one of the app's own, even inside a provider
const wrongRole: AuthSession = { user: { id: 'u-1', role: 'librarian' } }

// @ts-expect-error a user without an id is not an AuthUser
const noId: AuthSession = { user: { role: 'admin' } }

export const authPlugin = definePlugin({
  name: 'typed-auth',
  provides: Auth,
  setup: ({ provide }) => provide(Auth, provider),
})

export const checked = { provider, wrongRole, noId }
