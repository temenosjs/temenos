import { currentTenant } from '../context'
import { BadRequestException, NotFoundException, UnauthorizedException } from '../errors'
import type { RouteGuard } from '../routes/guard'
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

/**
 * The tenant is in a request header (default `x-tenant-id`). The header is the client's word: pair
 * it with `requireMembership()`, or any logged-in user can work as any tenant.
 */
export function tenantFromHeader(name = 'x-tenant-id'): TenantResolver {
  return (request) => request.headers.get(name)
}

/**
 * The tenant is the subdomain: `acme.library.example.com` is `acme` with `base: 'library.example.com'`.
 * Without `base`, the first label of a host with three or more labels. The bare base host has no tenant.
 * The host is the client's word too: pair it with `requireMembership()`.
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

/**
 * The tenant is the path segment after `prefix`: with `tenantFromPath('/orgs')`, `/orgs/acme/books`
 * is `acme`. Paths outside `prefix` have no tenant. Pair it with `requireMembership()`, since the
 * path is the client's word.
 */
export function tenantFromPath(prefix: string): TenantResolver {
  const base = `/${prefix.replace(/^\/+|\/+$/g, '')}`
  return (request) => {
    const path = new URL(request.url).pathname
    if (!path.startsWith(`${base}/`)) return null
    const segment = path.slice(base.length + 1).split('/')[0]
    if (!segment) return null
    try {
      return decodeURIComponent(segment)
    } catch {
      return segment
    }
  }
}

/** Whether a user belongs to a tenant (an organization): your own lookup. */
export type MembershipCheck = (user: AuthUser, tenant: string) => boolean | Promise<boolean>

/**
 * A `guard` that lets in only members of the request's tenant. A visitor gets `401`; a request with
 * no tenant, or a user who is not a member, gets `404 NOT_FOUND`, the answer for a tenant that does
 * not exist, so a stranger cannot tell which organizations exist. It runs before validation.
 *
 * @example
 * export const app = createApp({ tenant: tenantFromPath('/orgs') })
 * export const bookRoutes = routes('/orgs/:org/books', {
 *   guard: requireMembership((user, org) => memberService.isMember(user.id, org)),
 * })
 */
export function requireMembership(isMember: MembershipCheck): RouteGuard {
  return async ({ user, tenant }) => {
    if (!user) throw new UnauthorizedException()
    if (tenant === null || !(await isMember(user, tenant))) throw new NotFoundException()
  }
}
