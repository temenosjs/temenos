import { Elysia } from 'elysia'
import { Auth, type AuthUser, definePlugin, t } from 'temenos'

/** What this plugin needs from a Better Auth instance. */
export interface BetterAuthInstance {
  /** Better Auth's own fetch handler; it serves sign-in, sign-up, callbacks and the rest. */
  handler(request: Request): Promise<Response>
  api: {
    getSession(input: { headers: Headers }): Promise<{ user: unknown; session: unknown } | null>
  }
}

/**
 * Serves Better Auth and makes its session the app's logged-in `user`.
 *
 * Better Auth's own `betterAuth()` builds the instance; this takes that instance. Import one of
 * them under another name — the usual choice is to keep `betterAuth` for this plugin and build the
 * instance in `src/auth/auth.ts`.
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
    temenos: '^0',
    provides: Auth,
    options: t.Object({
      /** Where Better Auth's own routes are served. Must match its `baseURL` path. */
      prefix: t.String({ default: '/api/auth' }),
    }),
    // a provider's routes belong here, not on the contract (ADR-036): this runs at `.use()` time
    routes: (resolved) =>
      // a plain Elysia instance: Better Auth owns these paths, and they must not require a login
      // (they are the login). `routes()` would add the macros and the login-by-default guard.
      new Elysia({ prefix: resolved.prefix }).all('/*', ({ request }: { request: Request }) =>
        auth.handler(request),
      ),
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
