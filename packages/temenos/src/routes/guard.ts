import { type AuthUser, currentTenant, currentUser } from '../context'

/** What a `guard` sees: the request before its body, query and params are validated. */
export interface GuardContext {
  readonly request: Request
  /** Path parameters as sent: strings, not yet checked against the route's `params`. */
  readonly params: Readonly<Record<string, string | undefined>>
  /** The logged-in user, or `null` on a public route without one. */
  readonly user: AuthUser | null
  /** The request's tenant (`createApp({ tenant })`), or `null`. */
  readonly tenant: string | null
}

/**
 * A check that runs before the request is validated: throw to refuse it (for example a
 * `NotFoundException`, so a stranger cannot tell a missing record from one they may not see).
 * Anything it returns is ignored. Given as the `guard` option of a route or of `routes()`.
 */
export type RouteGuard = (context: GuardContext) => unknown

/** Runs the guards in order; the first one that throws refuses the request. */
export async function runGuards(
  guards: RouteGuard | readonly RouteGuard[],
  request: Request,
  params: Record<string, string | undefined> | undefined,
): Promise<void> {
  const context: GuardContext = {
    request,
    params: params ?? {},
    user: currentUser() ?? null,
    tenant: currentTenant(),
  }
  for (const guard of Array.isArray(guards) ? guards : [guards]) await guard(context)
}
