import type { AnyElysia } from 'elysia'
import { type AuthUser, getContext, setTenant } from '../context'
import { assertTenantId, type TenantResolver } from '../tenant'
import { tenantFromServiceToken } from './auth'

/**
 * Finds the tenant of every request with the resolver given to `createApp({ tenant })` and keeps it
 * in the request context for `currentTenant()`. Runs after the user is known. A call from another
 * service whose token names a tenant keeps that tenant (ADR-121).
 */
export function resolveTenant<const App extends AnyElysia>(
  app: App,
  resolver: TenantResolver,
): App {
  return app.derive({ as: 'global' }, async (ctx) => {
    const { request, user } = ctx as unknown as { request: Request; user?: AuthUser | null }
    // a call from another service of the system brings its tenant in the signed token
    if (tenantFromServiceToken(getContext())) return {}
    const found = await resolver(request, user ?? null)
    if (found !== null && found !== undefined) setTenant(assertTenantId(found))
    return {}
  }) as unknown as App
}
