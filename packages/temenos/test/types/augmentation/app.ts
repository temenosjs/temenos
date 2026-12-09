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
