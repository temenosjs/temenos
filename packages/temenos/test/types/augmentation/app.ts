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
