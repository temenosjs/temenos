import type { AnyElysia } from 'elysia'
import { type AuthUser, currentTenant, getContext, setTenant } from '../context'
import { ForbiddenException } from '../errors'
import { assertTenantId, type TenantResolver } from '../tenant'
import { tenantFromCredential, tenantFromServiceToken } from './auth'

/**
 * Finds the tenant of every request with the resolver given to `createApp({ tenant })` and keeps it
 * in the request context for `currentTenant()`. Runs after the user is known. A call from another
 * service whose token names a tenant keeps that tenant (ADR-121). A credential that belongs to a
 * tenant (an API key's workspace) sets it, and a request for another tenant is `403 TENANT_MISMATCH`
 * (ADR-131).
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
    if (found === null || found === undefined) return {}
    const tenant = assertTenantId(found)
    // the credential belongs to one tenant (an API key's workspace): it cannot act for another
    if (tenantFromCredential(getContext())) {
      if (tenant !== currentTenant())
        throw new ForbiddenException('This credential belongs to another tenant', {
          code: 'TENANT_MISMATCH',
        })
      return {}
    }
    setTenant(tenant)
    return {}
  }) as unknown as App
}
