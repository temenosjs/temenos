import { Elysia } from 'elysia'
import { Auth, type AuthUser, definePlugin, type OpenAPIAdditions, t } from 'temenos'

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
 * Roles: Better Auth's admin plugin puts `role` on the user, and Temenos reads it. Only implement
 * the contract's `roles()` yourself if yours live somewhere else.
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
export function betterAuth(auth: BetterAuthInstance, options: { prefix?: string } = {}) {
  return definePlugin({
    name: 'better-auth',
    temenos: '^1',
    provides: Auth,
    options: t.Object({
      /** Where Better Auth's own routes are served. Must match its `baseURL` path. */
      prefix: t.String({ default: '/api/auth' }),
    }),
    // a provider's routes belong here, not on the contract (ADR-036): this runs at `.use()` time
    routes: (resolved) =>
      // a plain Elysia instance: Better Auth owns these paths, and they must not require a login
      // (they are the login). `routes()` would add the macros and the login-by-default guard.
      // Hidden from the API reference: `openapi` below lists the real routes behind it instead.
      new Elysia({ prefix: resolved.prefix }).all(
        '/*',
        ({ request }: { request: Request }) => auth.handler(request),
        { detail: { hide: true } },
      ),
    openapi: (resolved) => authReference(auth, resolved.prefix),
    setup: ({ provide }) =>
      provide(Auth, {
        async getSession(request) {
          const found = await auth.api.getSession({ headers: request.headers })
          if (!found) return null
          return { user: found.user as AuthUser, session: found.session }
        },
        // Better Auth keeps the session in a cookie, which is what turns the CSRF checks on
        cookieBased: true,
      }),
  })(options)
}
