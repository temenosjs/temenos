import type { AuthUser } from '../context'
import type { AuthProvider, AuthSession } from './contracts'

/** For each chain: whether the provider that answers `request` keeps its session in a cookie. */
const cookieOf = new WeakMap<AuthProvider, (request: Request) => boolean>()

/**
 * `true` when the provider that answers this request keeps its session in a cookie, which is what
 * the CSRF checks protect. A request an API key answers alone carries its own credential, so a
 * cookie that comes with it gives no ambient login to ride.
 */
export function answersWithCookie(provider: AuthProvider, request: Request): boolean {
  const pick = cookieOf.get(provider)
  return pick ? pick(request) : provider.cookieBased === true
}

/**
 * Several Auth providers as one (ADR-131). A request goes to the first provider that `claims` it,
 * whose answer is final; otherwise the providers without `claims` are asked in order and the first
 * session wins. `roles()` is asked of the provider that found the user, and the CSRF checks are on
 * when any provider keeps its session in a cookie.
 */
export function chainAuthProviders(providers: readonly AuthProvider[]): AuthProvider {
  const claiming = providers.filter((p) => typeof p.claims === 'function')
  const rest = providers.filter((p) => typeof p.claims !== 'function')
  /** Which provider logged each user in, for `roles()`. */
  const foundBy = new WeakMap<object, AuthProvider>()
  const note = (provider: AuthProvider, session: AuthSession | null) => {
    if (session?.user && typeof session.user === 'object') foundBy.set(session.user, provider)
    return session
  }
  const chain: AuthProvider = {
    async getSession(request) {
      for (const provider of claiming)
        if (provider.claims?.(request)) return note(provider, await provider.getSession(request))
      for (const provider of rest) {
        const session = await provider.getSession(request)
        if (session) return note(provider, session)
      }
      return null
    },
    cookieBased: providers.some((p) => p.cookieBased),
    claims: (request) => claiming.some((p) => p.claims?.(request)),
  }
  if (providers.some((p) => p.roles)) {
    chain.roles = (user: AuthUser) => {
      const provider = foundBy.get(user)
      if (provider?.roles) return provider.roles(user)
      const { role, roles } = user as { role?: unknown; roles?: unknown }
      if (Array.isArray(roles)) return roles.filter((r): r is string => typeof r === 'string')
      return typeof role === 'string' ? [role] : []
    }
  }
  cookieOf.set(chain, (request) => {
    const claimer = claiming.find((p) => p.claims?.(request))
    return claimer ? claimer.cookieBased === true : rest.some((p) => p.cookieBased)
  })
  return chain
}
