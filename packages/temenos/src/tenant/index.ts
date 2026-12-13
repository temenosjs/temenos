import { currentTenant } from '../context'
import { BadRequestException } from '../errors'
import { assertTenantId } from './validate'

export { assertTenantId }

import type { AuthUser } from '../context'

/**
 * Finds the tenant of a request: a short id such as `'acme'`, or `null`/`undefined` when the request
 * has none (a public page, a platform admin). Given as `createApp({ tenant })`.
 */
export type TenantResolver = (
  request: Request,
  user: AuthUser | null,
) => string | null | undefined | Promise<string | null | undefined>

/** The tenant of this request, or a `400 TENANT_REQUIRED` when it has none. */
export function requireTenant(): string {
  const id = currentTenant()
  if (id === null) {
    throw new BadRequestException('This request needs a tenant', { code: 'TENANT_REQUIRED' })
  }
  return id
}

/** The tenant is in a request header (default `x-tenant-id`). */
export function tenantFromHeader(name = 'x-tenant-id'): TenantResolver {
  return (request) => request.headers.get(name)
}

/**
 * The tenant is the subdomain: `acme.library.example.com` is `acme` with `base: 'library.example.com'`.
 * Without `base`, the first label of a host with three or more labels. The bare base host has no tenant.
 */
export function tenantFromSubdomain(options: { base?: string } = {}): TenantResolver {
  const base = options.base?.toLowerCase()
  return (request) => {
    const host = new URL(request.url).hostname.toLowerCase()
    if (base) {
      if (!host.endsWith(`.${base}`)) return null
      const label = host.slice(0, -(base.length + 1))
      return label.includes('.') ? null : label
    }
    const labels = host.split('.')
    return labels.length >= 3 ? (labels[0] ?? null) : null
  }
}

/** The tenant is a field of the logged-in user (default `tenantId`). A visitor has none. */
export function tenantFromUser(field = 'tenantId'): TenantResolver {
  return (_request, user) => {
    const value = (user as Record<string, unknown> | null)?.[field]
    return typeof value === 'string' ? value : null
  }
}
