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
   * Requests for one account, from any address: the `email`, `username` or `phoneNumber` Better
   * Auth reads on that route, from a JSON or a form body. Requests to such a route whose account
   * cannot be read share one budget per route. Default `{ max: 5, per: '10m' }`.
   */
  perAccount?: AuthBudget
}

/**
 * The routes that check a password or a code, send a mail or a text message, or create an account:
 * where guessing and abuse happen. POST only; Better Auth serves the rest under the same paths.
 * `test/audit2-auth-routes.test.ts` fails when the installed Better Auth has a route this list and
 * its own reviewed list do not know.
 */
export const GUARDED = [
  '/sign-in/*',
  '/sign-up/*',
  '/forget-password',
  '/forget-password/*',
  '/request-password-reset',
  '/reset-password',
  '/send-verification-email',
  '/change-password',
  '/verify-password',
  '/change-email',
  '/delete-user',
  '/two-factor/*',
  '/email-otp/*',
  '/phone-number/*',
  '/one-time-token/verify',
  '/siwe/verify',
] as const

type AccountField = 'email' | 'username' | 'phoneNumber'

/**
 * Which body field names the account on each guarded route: the one Better Auth itself reads there.
 * `null`: the route names no account in its body (it works on the session, a token or a provider),
 * so only the address budget counts it.
 */
export const ACCOUNT_FIELD: Record<string, AccountField | null> = {
  '/sign-in/email': 'email',
  '/sign-in/email-otp': 'email',
  '/sign-in/magic-link': 'email',
  '/sign-in/username': 'username',
  '/sign-in/phone-number': 'phoneNumber',
  '/sign-in/social': null,
  '/sign-in/anonymous': null,
  '/sign-up/email': 'email',
  '/forget-password': 'email',
  '/forget-password/email-otp': 'email',
  '/request-password-reset': 'email',
  '/reset-password': null,
  '/send-verification-email': 'email',
  '/change-password': null,
  '/verify-password': null,
  '/change-email': null,
  '/delete-user': null,
  '/two-factor/disable': null,
  '/two-factor/enable': null,
  '/two-factor/generate-backup-codes': null,
  '/two-factor/get-totp-uri': null,
  '/two-factor/send-otp': null,
  '/two-factor/verify-backup-code': null,
  '/two-factor/verify-otp': null,
  '/two-factor/verify-totp': null,
  '/email-otp/send-verification-otp': 'email',
  '/email-otp/check-verification-otp': 'email',
  '/email-otp/verify-email': 'email',
  '/email-otp/request-password-reset': 'email',
  '/email-otp/reset-password': 'email',
  '/email-otp/change-email': null,
  '/email-otp/request-email-change': null,
  '/phone-number/send-otp': 'phoneNumber',
  '/phone-number/verify': 'phoneNumber',
  '/phone-number/request-password-reset': 'phoneNumber',
  '/phone-number/reset-password': 'phoneNumber',
  '/one-time-token/verify': null,
  '/siwe/verify': null,
}

const ACCOUNT_FIELDS = ['email', 'username', 'phoneNumber'] as const

/** Whether `path` (without the prefix) is one of the guarded routes. */
export const isGuarded = (path: string): boolean =>
  GUARDED.some((pattern) =>
    pattern.endsWith('/*')
      ? path.startsWith(pattern.slice(0, -1)) && path.length > pattern.length - 1
      : path === pattern,
  )

/**
 * The body as Better Auth will read it: JSON, or a form when the content type says so (the last
 * value of a repeated name counts, as there). `undefined` for a body it would not take fields from.
 */
async function fieldsOf(request: Request): Promise<Record<string, unknown> | undefined> {
  const type = (request.headers.get('content-type') ?? '').toLowerCase()
  // the body is Better Auth's to read: a copy is read here
  const copy = request.clone()
  let fields: unknown
  try {
    if (/^application\/([a-z0-9.+-]*\+)?json/.test(type)) fields = await copy.json()
    else if (type.includes('application/x-www-form-urlencoded')) {
      const read: Record<string, unknown> = {}
      for (const [name, value] of new URLSearchParams(await copy.text())) read[name] = value
      fields = read
    } else if (type.includes('multipart/form-data')) {
      const read: Record<string, unknown> = {}
      ;(await copy.formData()).forEach((value, name) => {
        read[name] = value
      })
      fields = read
    }
  } catch {
    return undefined
  }
  return fields && typeof fields === 'object' && !Array.isArray(fields)
    ? (fields as Record<string, unknown>)
    : undefined
}

/** A field's value as an account name, or `null` when it is not a usable string. */
const named = (fields: Record<string, unknown>, field: AccountField): string | null => {
  const value = Object.hasOwn(fields, field) ? fields[field] : undefined
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null
}

/**
 * The name the account budget counts a request under (ADR-152): the account in the field Better
 * Auth reads on that route. A request to such a route whose account cannot be read is counted in
 * one bucket shared by all such requests to the route, never left out. `null` only for the routes
 * that name no account in the body.
 */
export const accountOf =
  (prefix: string) =>
  async ({ body, request }: RateLimitRequest): Promise<string | null> => {
    const pathname = new URL(request.url).pathname
    const base = prefix.replace(/\/+$/, '')
    const path = pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname
    const known = Object.hasOwn(ACCOUNT_FIELD, path)
    const field = known ? ACCOUNT_FIELD[path] : undefined
    if (known && field === null) return null
    const fields =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : await fieldsOf(request)
    const unreadable = `unreadable:${path}`
    if (field) return (fields && named(fields, field)) ?? unreadable
    // a route this list does not know (a newer Better Auth, another plugin): the first account
    // field it carries, or none to count
    if (!fields) return null
    for (const name of ACCOUNT_FIELDS) {
      const account = named(fields, name)
      if (account) return account
    }
    return null
  }

const LOCAL_ADDRESS = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?=[:/]|$)/i

/**
 * Says at start, in production, when Better Auth was given a development address. The app still
 * starts: an API used only by scripts works with it, and nothing else would show the mistake.
 */
function checkBaseUrl(auth: BetterAuthInstance, logger: Logger): void {
  if (process.env.NODE_ENV !== 'production') return
  const configured = (auth.options as { baseURL?: unknown } | undefined)?.baseURL
  const url = typeof configured === 'string' ? configured : process.env.BETTER_AUTH_URL
  if (typeof url !== 'string' || !/^http:/i.test(url)) return
  const fix =
    'Set BETTER_AUTH_URL (the baseURL of the Better Auth instance) to the public https address of the app, such as https://library.example.com.'
  if (LOCAL_ADDRESS.test(url))
    logger.error(
      `Better Auth's address is '${url}' in production. Session cookies are sent without Secure, the links in reset and verification mails point at that address, and browsers on the real site are refused with INVALID_ORIGIN. ${fix}`,
    )
  else
    logger.warn(
      `Better Auth's address '${url}' is plain http in production, so session cookies are sent without Secure. ${fix}`,
    )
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
  const budgets: [RateLimitOptions, RateLimitOptions] | false =
    rateLimit === false
      ? false
      : [
          { ...(rateLimit?.perAddress ?? { max: 10, per: '1m' }), algorithm: 'sliding' },
          {
            ...(rateLimit?.perAccount ?? { max: 5, per: '10m' }),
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
      if (budgets === false)
        return users ? (new Elysia().use(users).use(all) as unknown as typeof all) : all
      // the routes that check a password or send mail get tighter budgets, per address and per
      // account, in place of the app's default (ADR-152). Public: they are the login.
      const limits: RateLimitOptions[] = [
        budgets[0],
        { ...budgets[1], by: accountOf(resolved.prefix) },
      ]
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
      checkBaseUrl(auth, pluginLogger)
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
