import { Elysia } from 'elysia'
import type { AuthUser } from '../context'
import { requireLogin } from '../elysia/auth'
import { type ErrorResponses, type ErrorsInput, errorResponses, macros } from '../elysia/macros'
import { SECURITY_SCHEME } from '../elysia/openapi'

/** Options of `routes()`. */
export interface RoutesOptions {
  /** Errors documented on every route of the module: one `errors()` object or a list of them. */
  errors?: ErrorsInput
  /** OpenAPI tag. Default: the prefix, capitalized (`'/loans'` → `'Loans'`). */
  tag?: string
  /** Make the whole module public. */
  public?: boolean
}

function defaultTag(prefix: string): string {
  const word = prefix.split('/').find((part) => part && !part.startsWith(':')) ?? 'Default'
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * A module's routes: an Elysia instance under `prefix` with the Temenos route options (`public`,
 * `role`, `errors`, `timeout`, `cache`). Routes require a logged-in user unless `public`.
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
  const base = requireLogin(new Elysia({ prefix }).use(macros))
    // type only: `user` is set by createApp(); a no-op at runtime, so it never replaces the real value
    .resolve(() => ({}) as { user: Options['public'] extends true ? undefined : AuthUser })
  const guarded = base.guard({
    detail: { tags: [options.tag ?? defaultTag(prefix)], security: [{ [SECURITY_SCHEME]: [] }] },
    response: errorResponses(options.errors) as ErrorResponses<Options['errors']>,
  })
  // the macro does the work at runtime; its type effect is declared by the resolve above
  if (options.public) (guarded as unknown as Elysia).guard({ public: true } as never)
  return guarded
}
