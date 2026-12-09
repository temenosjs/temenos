import type { AuthUser } from '../context'

/**
 * What the app needs from an auth plugin. Internal until the plugin API (`Auth` contract) lands;
 * tests and fixtures install a stand-in with `setAuthProvider`.
 */
export interface AuthProvider {
  /** The session for this request, or `null` when nobody is logged in. */
  getSession(request: Request): Promise<{ user: AuthUser } | null> | { user: AuthUser } | null
}

const providers = new WeakMap<object, AuthProvider>()

/** Installs the auth provider of one app. */
export function setAuthProvider(app: object, provider: AuthProvider): void {
  providers.set(app, provider)
}

export function getAuthProvider(app: object): AuthProvider | undefined {
  return providers.get(app)
}
