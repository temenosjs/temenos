import { Elysia } from 'elysia'
import {
  Auth,
  type AuthUser,
  currentRequest,
  type Duration,
  definePlugin,
  type Logger,
  type OpenAPIAdditions,
  type RateLimitOptions,
  type RateLimitRequest,
  routes,
  t,
} from 'temenos'
import { endingConnections } from './connections'
import { recordSignInAs } from './dashboard/audit'
import { adminCommand } from './dashboard/command'
import type { UserDashboardOptions } from './dashboard/options'
import { checkDashboard, dashboardRoutes } from './dashboard/routes'

/** What this plugin needs from a Better Auth instance. */
export interface BetterAuthInstance {
  /** Better Auth's own fetch handler; it serves sign-in, sign-up, callbacks and the rest. */
  handler(request: Request): Promise<Response>
  api: {
    getSession(input: { headers: Headers }): Promise<{ user: unknown; session: unknown } | null>
    /**
     * Present when Better Auth's `openAPI()` plugin is on. Its routes then appear in the app's
     * API reference.
     */
    generateOpenAPISchema?: () => Promise<unknown>
  }
  /** The options the instance was made with: read for the headers it takes the client address from. */
  options?: object
}

/**
 * The request Better Auth gets: its client address headers say what Temenos JS worked out (the socket,
 * or the `X-Forwarded-For` hop `TRUST_PROXY` points at), never what the client wrote (ADR-154).
 * Better Auth's rate limits and the address it stores on a session read these headers; left as sent,
 * a made-up address got a fresh limit on every request, and an address list it could not parse put
 * every such request in one shared bucket that real users then shared.
 */
export function withClientAddress(
  request: Request,
  headers: readonly string[],
  ip: string | null,
): Request {
  if (!ip && !headers.some((name) => request.headers.has(name))) return request
  const rewritten = new Headers(request.headers)
  for (const name of headers) rewritten.delete(name)
  if (ip) rewritten.set(headers[0] ?? 'x-forwarded-for', ip)
  return new Request(request, { headers: rewritten })
}

/** Whether a request came through a proxy Temenos JS was not told to trust (`TRUST_PROXY` unset). */
const untrustedProxy = (request: Request, ip: string | null): boolean => {
  const forwarded = request.headers.get('x-forwarded-for')
  if (!forwarded || !ip) return false
  return !forwarded.split(',').some((hop) => hop.trim() === ip)
}

type Operation = { tags?: string[]; [key: string]: unknown }
type BetterAuthDocument = {
  paths?: Record<string, Record<string, Operation>>
  components?: Record<string, Record<string, unknown>>
  tags?: { name: string; description?: string }[]
}

/** Better Auth's `Default` group is `Auth`; a plugin's group (`Admin`) becomes `Auth: Admin`. */
const tagOf = (name: string) => (name === 'Default' ? 'Auth' : `Auth: ${name}`)

/**
 * Better Auth's own OpenAPI document, made to fit the app's: paths under the prefix, operations
 * grouped under `Auth` tags. Empty when Better Auth's `openAPI()` plugin is off.
 */
async function authReference(auth: BetterAuthInstance, prefix: string): Promise<OpenAPIAdditions> {
  const generate = auth.api.generateOpenAPISchema
  if (typeof generate !== 'function') return {}
  const doc = (await generate.call(auth.api)) as BetterAuthDocument
  const base = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix
  const paths: Record<string, Record<string, Operation>> = {}
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    const methods: Record<string, Operation> = {}
    for (const [method, operation] of Object.entries(item)) {
      methods[method] = { ...operation, tags: (operation.tags ?? ['Default']).map(tagOf) }
    }
    paths[`${base}${path}`] = methods
  }
  return {
    paths,
    ...(doc.components && { components: doc.components }),
    tags: (doc.tags ?? []).map((tag) => ({ ...tag, name: tagOf(tag.name) })),
  }
}

/** One budget of `betterAuth({ rateLimit })`. */
export interface AuthBudget {
  /** Requests allowed per window. */
  max: number
  /** Window length: seconds, or `'1m'`, `'15m'`. */
  per: Duration
}

/** `rateLimit` of `betterAuth()`: the budgets of the routes that check a password or send mail. */
export interface AuthRateLimit {
  /** Requests from one address. Default `{ max: 10, per: '1m' }`. */
  perAddress?: AuthBudget
  /**
   * Requests for one account (the `email`, `username` or `phoneNumber` in the body), from any
   * address. Default `{ max: 5, per: '10m' }`.
   */
  perAccount?: AuthBudget
}

/**
 * The routes that check a password, send a mail or a code, or create an account: where guessing
 * and abuse happen. POST only; Better Auth serves the rest under the same paths.
 */
const GUARDED = [
  '/sign-in/*',
  '/sign-up/*',
  '/forget-password',
  '/request-password-reset',
  '/reset-password',
  '/send-verification-email',
  '/change-password',
  '/two-factor/*',
  '/email-otp/*',
  '/phone-number/*',
] as const

/** The account a request is for: the `email`, `username` or `phoneNumber` it carries. */
async function accountOf({ body, request }: RateLimitRequest): Promise<string | null> {
  let fields = body
  if (fields === undefined && /json/i.test(request.headers.get('content-type') ?? '')) {
    // the body is Better Auth's to read: a copy is read here
    fields = await request
      .clone()
      .json()
      .catch(() => undefined)
  }
  if (!fields || typeof fields !== 'object') return null
  const { email, username, phoneNumber } = fields as Record<string, unknown>
  const account = [email, username, phoneNumber].find((v) => typeof v === 'string' && v.trim())
  return typeof account === 'string' ? account.trim().toLowerCase() : null
}

/**
 * Serves Better Auth and makes its session the app's logged-in `user`.
 *
 * Better Auth's own `betterAuth()` builds the instance; this takes that instance. Import one of
 * them under another name — the usual choice is to keep `betterAuth` for this plugin and build the
 * instance in `src/auth/auth.ts`.
 *
 * API reference: add Better Auth's `openAPI()` plugin (from `better-auth/plugins`) and its routes,
 * request bodies and responses appear in the app's own `/docs`, grouped under `Auth`.
 *
 * Roles: Better Auth's admin plugin puts `role` on the user, and Temenos JS reads it. Only implement
 * the contract's `roles()` yourself if yours live somewhere else.
 *
 * `dashboard: true` serves a page at `/admin/users` where users with the role `admin` manage users.
 * It follows the instance's configuration: its fields, sign-in methods and plugins.
 *
 * @example
 * // src/auth/auth.ts
 * import { betterAuth as createAuth } from 'better-auth'
 * export const auth = createAuth({ database: pool, emailAndPassword: { enabled: true } })
 *
 * // src/app.ts
 * import { betterAuth } from '@temenosjs/better-auth'
 * export const app = createApp().use(betterAuth(auth)).use(memberRoutes)
 */
export function betterAuth(
  auth: BetterAuthInstance,
  options: {
    prefix?: string
    rateLimit?: false | AuthRateLimit
    dashboard?: boolean | UserDashboardOptions
  } = {},
) {
  const { rateLimit, dashboard: dashboardOption, ...rest } = options
  // off unless asked for: it shows personal data
  const dashboard = dashboardOption === true ? {} : dashboardOption || undefined
  const limits: RateLimitOptions[] | false =
    rateLimit === false
      ? false
      : [
          { ...(rateLimit?.perAddress ?? { max: 10, per: '1m' }), algorithm: 'sliding' },
          {
            ...(rateLimit?.perAccount ?? { max: 5, per: '10m' }),
            by: accountOf,
            algorithm: 'sliding',
          },
        ]
  const configured = (
    auth.options as
      | { advanced?: { ipAddress?: { ipAddressHeaders?: readonly string[] } } }
      | undefined
  )?.advanced?.ipAddress?.ipAddressHeaders
  const addressHeaders = configured?.length ? [...configured] : ['x-forwarded-for']
  let logger: Logger | undefined
  let warned = process.env.NODE_ENV !== 'production'
  const serve = ({ request }: { request: Request }) => {
    const ip = currentRequest()?.ip ?? null
    if (!warned && untrustedProxy(request, ip)) {
      warned = true
      logger?.warn(
        'Better Auth sees the address of the proxy in front of the app, so every client behind it shares one sign-in limit. Set TRUST_PROXY to the number of proxies (1 behind one load balancer).',
        { ip },
      )
    }
    const handled = () => auth.handler(withClientAddress(request, addressHeaders, ip))
    // a sign-out, a ban or a role change also closes that user's open sockets and streams
    const answer = () =>
      endingConnections(
        request,
        handled,
        async () =>
          ((await auth.api.getSession({ headers: request.headers }))?.user as { id?: unknown })?.id,
        logger?.warn.bind(logger),
      )
    // signing in as someone else is the one dashboard action that Better Auth serves itself
    if (dashboard && new URL(request.url).pathname.endsWith('/admin/impersonate-user'))
      return recordSignInAs(answer)
    return answer()
  }
  return definePlugin({
    name: 'better-auth',
    temenos: '^1',
    provides: Auth,
    options: t.Object({
      /** Where Better Auth's own routes are served. Must match its `baseURL` path. */
      prefix: t.String({ default: '/api/auth' }),
    }),
    // a provider's routes belong here, not on the contract (ADR-036): this runs at `.use()` time
    routes: (resolved) => {
      // a plain Elysia instance: Better Auth owns these paths, and they must not require a login
      // (they are the login). `routes()` would add the macros and the login-by-default guard.
      // Hidden from the API reference: `openapi` below lists the real routes behind it instead.
      const all = new Elysia({ prefix: resolved.prefix }).all('/*', serve, {
        detail: { hide: true },
      })
      const users =
        dashboard &&
        dashboardRoutes({
          auth,
          authPrefix: resolved.prefix.replace(/\/+$/, ''),
          options: dashboard,
          logger: () => logger,
        })
      if (limits === false)
        return users ? (new Elysia().use(users).use(all) as unknown as typeof all) : all
      // the routes that check a password or send mail get tighter budgets, per address and per
      // account, in place of the app's default (ADR-152). Public: they are the login.
      let guarded = routes(resolved.prefix, { public: true })
      for (const path of GUARDED)
        guarded = guarded.post(path, serve, {
          detail: { hide: true },
          rateLimit: limits,
        }) as unknown as typeof guarded
      // typed as the catch-all: the guarded routes add nothing a client calls through the type
      const served = new Elysia().use(guarded).use(all)
      return (users ? served.use(users) : served) as unknown as typeof all
    },
    openapi: (resolved) => authReference(auth, resolved.prefix),
    setup: ({ provide, logger: pluginLogger }) => {
      logger = pluginLogger
      provide(Auth, {
        async getSession(request) {
          const found = await auth.api.getSession({ headers: request.headers })
          if (!found) return null
          // the sockets and streams opened with this session are closed when it ends
          const expiresAt = (found.session as { expiresAt?: unknown } | null)?.expiresAt
          return {
            user: found.user as AuthUser,
            session: found.session,
            ...(expiresAt instanceof Date && { expiresAt }),
          }
        },
        // Better Auth keeps the session in a cookie, which is what turns the CSRF checks on
        cookieBased: true,
      })
    },
    commands: [adminCommand(auth)],
    ...(dashboard && { onStart: () => checkDashboard(auth, dashboard) }),
  })(rest)
}
