import type { AnyElysia } from 'elysia'
import { type AuthProvider, getAuthProvider } from '../auth/provider'
import { type AuthUser, setUser } from '../context'
import { UnauthorizedException } from '../errors'

type RouteInfo = { method: string; path: string; hooks?: { detail?: { security?: unknown[] } } }

/**
 * Resolves the logged-in user for every request (a `null` user when there is no auth provider or
 * no session) and keeps it in the request context for `currentUser()`. Part of `createApp()`.
 */
export function resolveUser<const App extends AnyElysia>(app: App): App {
  const withSession = async (provider: AuthProvider, request: Request) => {
    const session = await provider.getSession(request)
    const user = session?.user ?? null
    if (user) setUser(user)
    return { user: user as unknown as AuthUser }
  }
  // Not `async`: an app without an auth provider answers at once, without building a promise.
  return app.derive({ as: 'global' }, ({ request }) => {
    const provider = getAuthProvider(app)
    if (!provider) return { user: null as unknown as AuthUser }
    return withSession(provider, request)
  }) as unknown as App
}

/**
 * Makes every route of a `routes()` module require a logged-in user (401) unless it is `public`.
 *
 * Whether a route is public is read lazily from the route's own `public` marker (ADR-002): a
 * guard-level hook cannot be cancelled by a route-level option, so one local hook looks the route
 * up in the module (cached per method and path). It stays local: a scoped hook would leak into
 * sibling modules.
 */
export function requireLogin<const App extends AnyElysia>(module: App): App {
  const isPublic = new Map<string, boolean>()
  return module.derive((ctx) => {
    const { request, route, user } = ctx as unknown as {
      request: Request
      route: string
      user?: AuthUser | null
    }
    if (user) return {}
    const key = `${request.method} ${route}`
    let open = isPublic.get(key)
    if (open === undefined) {
      const found = (module as unknown as { routes: RouteInfo[] }).routes.find(
        (r) => r.method === request.method && r.path === route,
      )
      open = found?.hooks?.detail?.security?.length === 0
      isPublic.set(key, open)
    }
    if (!open) throw new UnauthorizedException()
    return {}
  }) as unknown as App
}
