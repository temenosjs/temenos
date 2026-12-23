import { Elysia } from 'elysia'
import { type AuthUser, getContext } from '../context'
import { requireLogin } from '../elysia/auth'
import { type ErrorResponses, type ErrorsInput, errorResponses, macros } from '../elysia/macros'
import { SECURITY_SCHEME } from '../elysia/openapi'
import { withSockets } from '../elysia/ws'
import { UnauthorizedException } from '../errors'
import { TemenosConfigError } from '../errors/config-error'
import { callerOf } from '../services/token'
import { type RouteGuard, runGuards } from './guard'

/** Options of `routes()`. */
export interface RoutesOptions {
  /** Errors documented on every route of the module: one `errors()` object or a list of them. */
  errors?: ErrorsInput
  /** OpenAPI tag. Default: the prefix, capitalized (`'/loans'` → `'Loans'`). */
  tag?: string
  /** Make the whole module public. */
  public?: boolean
  /**
   * Only other services of the system may call these routes: a call without a valid service token
   * (from `service()`) is refused with `401`. Hidden from the API reference. `user` is the user the
   * calling service acts for, or `null` when it acts for nobody. Not with `public`.
   */
  internal?: boolean
  /**
   * Checks every route of the module runs before its request is validated, after the login check:
   * throw to refuse. `requireMembership()` is one.
   */
  guard?: RouteGuard | readonly RouteGuard[]
}

function defaultTag(prefix: string): string {
  const word = prefix.split('/').find((part) => part && !part.startsWith(':')) ?? 'Default'
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * A module's routes: an Elysia instance under `prefix` with the Temenos JS route options (`public`,
 * `role`, `errors`, `timeout`, `cache`). Routes require a logged-in user unless `public`, or a
 * call from another service when `internal`.
 *
 * @example
 * import { routes, t } from 'temenos'
 *
 * export const loanRoutes = routes('/loans', { tag: 'Loans' })
 *   .get('/', () => [], { response: t.Array(t.Object({ id: t.Number() })) })
 *   .post('/', ({ user, body }) => ({ id: 1 }), { role: 'member', body: t.Object({ bookId: t.String() }) })
 */
export function routes<
  const Prefix extends string,
  const Options extends RoutesOptions = Record<never, never>,
>(prefix: Prefix, options: Options = {} as Options) {
  if (options.internal && options.public) {
    throw new TemenosConfigError(
      `routes('${prefix}'): a module is either public or internal, not both. Internal routes take only calls from other services.`,
    )
  }
  const base = requireLogin(new Elysia({ prefix }).use(macros))
    // type only: `user` is set by createApp(); a no-op at runtime, so it never replaces the real value
    .resolve(
      () =>
        ({}) as {
          user: Options['public'] extends true
            ? undefined
            : Options['internal'] extends true
              ? AuthUser | null
              : AuthUser
        },
    )
  const tags = [options.tag ?? defaultTag(prefix)]
  // typed as the login detail either way, so the module's type does not depend on `internal`
  const detail = (
    options.internal
      ? // no login needed (the service token is the check), and never in the API reference
        { tags, security: [], hide: true, 'x-internal': true }
      : { tags, security: [{ [SECURITY_SCHEME]: [] }] }
  ) as { tags: string[]; security: { bearerAuth: never[] }[] }
  const guarded = base.guard({
    detail,
    response: errorResponses(options.errors) as ErrorResponses<Options['errors']>,
  })
  if (options.internal) {
    // local, like requireLogin: it must not reach sibling modules
    ;(guarded as unknown as Elysia).derive(() => {
      if (callerOf(getContext()) === null) {
        throw new UnauthorizedException('Only other services of the system may call this route', {
          code: 'SERVICE_TOKEN_REQUIRED',
        })
      }
      return {}
    })
  }
  const moduleGuards = options.guard
  if (moduleGuards) {
    // local and before validation, like the route option: only this module's routes
    ;(guarded as unknown as Elysia).onTransform(async ({ request, params }) => {
      await runGuards(moduleGuards, request, params as Record<string, string> | undefined)
    })
  }
  // the macro does the work at runtime; its type effect is declared by the resolve above
  if (options.public) (guarded as unknown as Elysia).guard({ public: true } as never)
  // `.ws()` routes run as the checked user, with message checks and limits (ADR-126)
  return withSockets(guarded)
}
