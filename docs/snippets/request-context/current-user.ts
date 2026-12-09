import { currentUser } from 'temenos'

// #region augment
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
  }
}
// #endregion augment

// #region usage
/** A plain service function: no request parameter, the user comes from the request context. */
export function greeting(): string {
  const user = currentUser()
  return user ? `Hello ${user.id} (${user.role})` : 'Hello guest'
}
// #endregion usage
