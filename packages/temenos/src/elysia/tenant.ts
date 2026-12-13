import type { AnyElysia } from 'elysia'
import { type AuthUser, setTenant } from '../context'
import { assertTenantId, type TenantResolver } from '../tenant'

/**
 * Finds the tenant of every request with the resolver given to `createApp({ tenant })` and keeps it
 * in the request context for `currentTenant()`. Runs after the user is known.
 */
export function resolveTenant<const App extends AnyElysia>(
  app: App,
  resolver: TenantResolver,
): App {
  return app.derive({ as: 'global' }, async (ctx) => {
    const { request, user } = ctx as unknown as { request: Request; user?: AuthUser | null }
    const found = await resolver(request, user ?? null)
    if (found !== null && found !== undefined) setTenant(assertTenantId(found))
    return {}
  }) as unknown as App
}
