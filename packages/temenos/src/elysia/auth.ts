import type { AnyElysia } from 'elysia'
import { getAppConfig } from '../app/config'
import { type AuthProvider, getAuthProvider } from '../auth/provider'
import {
  type AuthUser,
  getContext,
  namesSagaStep,
  type RequestContext,
  rootContext,
  setTenant,
  setUser,
} from '../context'
import { UnauthorizedException } from '../errors'
import { logger } from '../logger'
import {
  SERVICE_TOKEN_HEADER,
  serviceSecrets,
  setCaller,
  userOfClaims,
  verifyServiceToken,
} from '../services/token'
import { assertTenantId } from '../tenant/validate'
import { routeFor, routeMethod } from './route-method'
import { acceptBudget } from './timeout'

type RouteInfo = { method: string; path: string; hooks?: { detail?: { security?: unknown[] } } }

/** Requests whose tenant came with a service token: `createApp({ tenant })` does not look again. */
const tenantFromToken = new WeakSet<RequestContext>()

/** `true` when this request's tenant was set from the calling service's token. */
export function tenantFromServiceToken(context: RequestContext | undefined): boolean {
  return context !== undefined && tenantFromToken.has(rootContext(context))
}

/** Requests whose tenant is the one their credential belongs to (an API key's workspace). */
const tenantFromSession = new WeakSet<RequestContext>()

/** `true` when this request's tenant was set by the session's `tenant` (ADR-131). */
export function tenantFromCredential(context: RequestContext | undefined): boolean {
  return context !== undefined && tenantFromSession.has(rootContext(context))
}

/** Requests from outside the system passed on by a gateway (an edge service token). */
const edgeRequests = new WeakSet<RequestContext>()

/** `true` when this request came from outside through a gateway (its token has `edg`). */
export function cameThroughGateway(context: RequestContext | undefined): boolean {
  return context !== undefined && edgeRequests.has(rootContext(context))
}

const refused = (reason: string) => {
  logger.warn('service call refused', { reason })
  return new UnauthorizedException('The service token is not valid', {
    code: 'INVALID_SERVICE_TOKEN',
  })
}

/**
 * A call from another service of the system: checks its token (signature, times, audience = this
 * service), notes the calling service and takes the acting user from the token. A token that does
 * not pass is refused with 401, never ignored.
 */
function fromServiceToken(app: AnyElysia, token: string, request: Request) {
  const name = getAppConfig(app).service.name
  if (!name)
    throw refused(
      'this app has no service name: set createApp({ service: { name } }) or SERVICE_NAME',
    )
  const secrets = serviceSecrets()
  if (secrets.length === 0) throw refused('SERVICE_SECRET is not set')
  const claims = verifyServiceToken(token, name, secrets)
  if (typeof claims === 'string') throw refused(claims)
  // the caller is a service of the system: the time it has left is this request's deadline too
  acceptBudget(request)
  const context = getContext()
  // a request from outside passed on by a gateway: the user is vouched for, but it is no service's
  // own call, so internal routes refuse it
  // a gateway's token vouches for the user, not for the request id, which came from outside
  if (claims.edg && namesSagaStep(context?.requestId))
    throw refused('a request from outside names a saga step in x-request-id')
  if (context && !claims.edg) setCaller(context, claims.iss)
  else if (context) edgeRequests.add(rootContext(context))
  // the key the user logged in with goes back on the user, so its scopes still limit them here
  const user = userOfClaims(claims)
  if (user) setUser(user)
  // the caller's tenant goes with the call: the callee works for the same tenant (ADR-121)
  if (claims.tnt) {
    setTenant(claims.tnt)
    if (context) tenantFromToken.add(rootContext(context))
  }
  return { user: user as unknown as AuthUser }
}

/**
 * Resolves the logged-in user for every request (a `null` user when there is no auth provider or
 * no session) and keeps it in the request context for `currentUser()`. A call from another service
 * (`x-service-token`) acts for the user its token names. Part of `createApp()`.
 */
export function resolveUser<const App extends AnyElysia>(app: App): App {
  const withSession = async (provider: AuthProvider, request: Request) => {
    const session = await provider.getSession(request)
    const user = session?.user ?? null
    if (user) {
      setUser(user)
      // the credential belongs to a tenant: the request works for it (ADR-131)
      if (session?.tenant) {
        setTenant(assertTenantId(session.tenant))
        const context = getContext()
        if (context) tenantFromSession.add(rootContext(context))
      }
    }
    return { user: user as unknown as AuthUser }
  }
  // Not `async`: an app without an auth provider answers at once, without building a promise.
  return app.derive({ as: 'global' }, ({ request }) => {
    const token = request.headers.get(SERVICE_TOKEN_HEADER)
    if (token !== null) return fromServiceToken(app, token, request)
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
    const method = routeMethod(request)
    const key = `${method} ${route}`
    let open = isPublic.get(key)
    if (open === undefined) {
      const found = routeFor((module as unknown as { routes: RouteInfo[] }).routes, method, route)
      open = found?.hooks?.detail?.security?.length === 0
      isPublic.set(key, open)
    }
    if (!open) throw new UnauthorizedException()
    return {}
  }) as unknown as App
}
