import type { AnyElysia } from 'elysia'
import type { AppConfig } from '../app/config'
import { getAuthProvider } from '../auth/provider'
import { ForbiddenException } from '../errors'
import { answersWithCookie } from '../plugins/auth-chain'
import { isUpgrade, routeFor, routeMethod } from './route-method'

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const PREFLIGHT_METHODS = 'GET, HEAD, POST, PUT, PATCH, DELETE'
const PREFLIGHT_MAX_AGE = '600'

type RouteInfo = { method: string; path: string; hooks?: { detail?: Record<string, unknown> } }

/** The origin of a `Referer` URL, or `undefined` when it is not one. */
function originOfReferer(referer: string | null): string | undefined {
  if (!referer) return undefined
  try {
    return new URL(referer).origin
  } catch {
    return undefined
  }
}

/** The last name in a forwarding header: the one the nearest proxy wrote. */
const lastOf = (value: string | null): string | undefined => value?.split(',').pop()?.trim()

/**
 * True when `origin` (of the page that sent the request) is this site's own.
 *
 * The host must be the one asked for: `Host`, or `X-Forwarded-Host` when a proxy or a site's
 * `apiProxy()` answers for the app (ADR-181). A page of another site cannot add that header without
 * a preflight, which `cors` decides, and the header is never believed on a request the browser
 * itself marks as coming from another origin (`Sec-Fetch-Site`, which a page cannot write): such a
 * page is judged by the list of origins alone.
 *
 * The scheme must be `http` or `https`, and not `http` when the site is known to be served over
 * TLS: by this server, or by the proxy in front that `trustProxy` believes (`X-Forwarded-Proto`).
 * An app behind a proxy it was not told about sees `http` for every request, so there `https` and
 * `http` pages of the host both pass.
 */
function sameSite(request: Request, origin: string, trustProxy: number): boolean {
  let from: URL
  try {
    from = new URL(origin)
  } catch {
    return false
  }
  if (from.protocol !== 'https:' && from.protocol !== 'http:') return false
  if (from.protocol === 'http:') {
    const secure =
      request.url.startsWith('https://') ||
      (trustProxy > 0 && lastOf(request.headers.get('x-forwarded-proto')) === 'https')
    if (secure) return false
  }
  let own: string | null | undefined = request.headers.get('host')
  if (own === null) {
    try {
      own = new URL(request.url).host
    } catch {}
  }
  if (from.host === own) return true
  const forwarded = request.headers.get('x-forwarded-host')
  if (forwarded === null) return false
  // a page of the site itself is `same-origin` to the browser; a browser that says otherwise is
  // on another origin, whatever the header names
  const site = request.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return false
  return from.host === forwarded.split(',')[0]?.trim()
}

/**
 * Security defaults of `createApp()`: response headers, CORS (with preflight) and the CSRF origin
 * check for cookie sessions (DESIGN §16, ADR-040).
 *
 * Headers and CORS are set in `onRequest` on Elysia's `set`, which every response path merges —
 * handlers, errors, 404s and a handler that returns its own `Response`. A preflight is answered
 * there too, before routing, so it needs no login and no route.
 */
export function securityDefaults<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const { cors, csrf, headers, trustProxy } = config.security
  const docsPath = config.docs.path
  const headerEntries = Object.entries(headers)
  const allowed = cors ? new Set(cors.origins) : undefined
  const anyOrigin = allowed?.has('*') ?? false

  /** `undefined`: not CORS-allowed. Otherwise the value of `access-control-allow-origin`. */
  const corsOrigin = (origin: string | null): string | undefined => {
    if (!cors || !origin) return undefined
    if (anyOrigin) return cors.credentials ? origin : '*' // '*' is not valid with credentials
    return allowed?.has(origin) ? origin : undefined
  }

  const corsHeaders = (origin: string | null): Record<string, string> => {
    const value = corsOrigin(origin)
    if (!value) return {}
    return {
      'access-control-allow-origin': value,
      ...(value !== '*' && { vary: 'Origin' }),
      ...(cors?.credentials && { 'access-control-allow-credentials': 'true' }),
    }
  }

  const onDocs = (url: string): boolean => {
    const start = url.indexOf('/', url.indexOf('//') + 2)
    const path = start === -1 ? '/' : url.slice(start)
    return path === docsPath || path.startsWith(`${docsPath}/`) || path.startsWith(`${docsPath}?`)
  }

  // the API reference is a page with scripts: a strict API CSP would blank it, so its pages get
  // every header but that one. Only worth checking when the reference is served and a CSP is set.
  const checkDocs = config.docs.enabled && 'content-security-policy' in headers
  const docsHeaders = Object.fromEntries(
    headerEntries.filter(([name]) => name !== 'content-security-policy'),
  )

  app.onRequest(({ request, set }) => {
    const out = set.headers as Record<string, string>
    Object.assign(out, checkDocs && onDocs(request.url) ? docsHeaders : headers)
    if (!cors) return
    const origin = request.headers.get('origin')
    Object.assign(out, corsHeaders(origin))
    if (request.method !== 'OPTIONS' || !request.headers.has('access-control-request-method'))
      return
    // a preflight: answered here, so it needs neither a login nor a route
    const preflight = new Headers(out as Record<string, string>)
    if (corsOrigin(origin)) {
      preflight.set('access-control-allow-methods', PREFLIGHT_METHODS)
      const asked = request.headers.get('access-control-request-headers')
      if (asked) preflight.set('access-control-allow-headers', asked)
      preflight.set('access-control-max-age', PREFLIGHT_MAX_AGE)
    }
    return new Response(null, { status: 204, headers: preflight })
  })

  if (!csrf) return app

  const allowedOrigins = new Set(csrf.origins)
  const optedOut = new Map<string, boolean>()
  return app.onTransform({ as: 'global' }, (ctx) => {
    const { request, route } = ctx as unknown as { request: Request; route: string }
    // a WebSocket upgrade is a GET, but it opens a two-way channel with the user's cookie: a
    // cross-site page must not open one (cross-site WebSocket hijacking)
    if (!UNSAFE.has(request.method) && !isUpgrade(request)) return
    // no cookie, no ambient login to ride: a bearer-token client is not a CSRF target
    if (!request.headers.has('cookie')) return
    const provider = getAuthProvider(app)
    if (!provider || !answersWithCookie(provider, request)) return

    const method = routeMethod(request)
    const key = `${method} ${route}`
    let off = optedOut.get(key)
    if (off === undefined) {
      const found = routeFor((app as unknown as { routes: RouteInfo[] }).routes, method, route)
      off = found?.hooks?.detail?.['x-csrf'] === false
      optedOut.set(key, off)
    }
    if (off) return

    const origin = request.headers.get('origin') ?? originOfReferer(request.headers.get('referer'))
    if (origin) {
      if (sameSite(request, origin, trustProxy) || allowedOrigins.has(origin)) return
    } else {
      // no Origin or Referer: old or non-browser clients. A browser says when it is cross-site.
      const site = request.headers.get('sec-fetch-site')
      if (site !== 'cross-site' && site !== 'same-site') return
    }
    throw new ForbiddenException('Cross-site request blocked', { code: 'CSRF_REJECTED' })
  }) as unknown as App
}
