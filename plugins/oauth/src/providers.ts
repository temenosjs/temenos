/** Who the identity provider says the person is. */
export interface OAuthProfile {
  /** `'google'` or `'github'`. */
  provider: string
  /** The provider's stable id for the person (Google `sub`, GitHub numeric id). Key your users on this, not the email. */
  id: string
  email?: string
  /** `true` only when the provider vouches for the email. */
  emailVerified?: boolean
  name?: string
  avatar?: string
  /** The provider's own answer, for anything else you need. */
  raw: unknown
}

export interface ProviderCredentials {
  clientId?: string
  clientSecret?: string
  /** Replaces the default scopes. */
  scopes?: string[]
  /** Other addresses, for a test double or an enterprise host. */
  endpoints?: { authorize?: string; token?: string; userinfo?: string; emails?: string }
}

/** A provider definition; build one with `google()` or `github()`. */
export interface OAuthProvider {
  name: string
  /** The environment variables the credentials default to. */
  envNames: { clientId: string; clientSecret: string }
  options: ProviderCredentials
  scopes: string[]
  /** Only sent when the provider documents it. */
  pkce: boolean
  authorizeUrl: string
  tokenUrl: string
  /** Extra query parameters on the authorization request. */
  authorizeParams: Record<string, string>
  profile(accessToken: string, endpoints: ProviderCredentials['endpoints']): Promise<OAuthProfile>
}

const json = async (response: Response, what: string) => {
  if (!response.ok) throw new Error(`${what} answered ${response.status}`)
  return (await response.json()) as Record<string, unknown>
}
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/**
 * Sign in with Google (OpenID Connect, scopes `openid email profile`). Credentials default to
 * `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Register
 * `<your base URL>/auth/google/callback` as an authorized redirect URI.
 */
export function google(options: ProviderCredentials = {}): OAuthProvider {
  const userinfo = options.endpoints?.userinfo ?? 'https://openidconnect.googleapis.com/v1/userinfo'
  return {
    name: 'google',
    envNames: { clientId: 'GOOGLE_CLIENT_ID', clientSecret: 'GOOGLE_CLIENT_SECRET' },
    options,
    scopes: options.scopes ?? ['openid', 'email', 'profile'],
    // Google's guide for web server apps does not document PKCE: state and the client secret protect the exchange
    pkce: false,
    authorizeUrl: options.endpoints?.authorize ?? 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: options.endpoints?.token ?? 'https://oauth2.googleapis.com/token',
    authorizeParams: { access_type: 'online' },
    async profile(accessToken) {
      const body = await json(
        await fetch(userinfo, { headers: { authorization: `Bearer ${accessToken}` } }),
        'google userinfo',
      )
      const id = text(body.sub)
      if (!id) throw new Error('google userinfo had no sub')
      return {
        provider: 'google',
        id,
        ...(text(body.email) && { email: text(body.email) as string }),
        emailVerified: body.email_verified === true,
        ...(text(body.name) && { name: text(body.name) as string }),
        ...(text(body.picture) && { avatar: text(body.picture) as string }),
        raw: body,
      }
    },
  }
}

/**
 * Sign in with GitHub (an OAuth app, scopes `read:user user:email`, PKCE). Credentials default to
 * `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Set the authorization callback URL to
 * `<your base URL>/auth/github/callback`. The email is the primary verified address from
 * `/user/emails`, so a person with a private email still has one.
 */
export function github(options: ProviderCredentials = {}): OAuthProvider {
  const userinfo = options.endpoints?.userinfo ?? 'https://api.github.com/user'
  const emails = options.endpoints?.emails ?? 'https://api.github.com/user/emails'
  const headers = (token: string) => ({
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'temenos-oauth',
  })
  return {
    name: 'github',
    envNames: { clientId: 'GITHUB_CLIENT_ID', clientSecret: 'GITHUB_CLIENT_SECRET' },
    options,
    scopes: options.scopes ?? ['read:user', 'user:email'],
    pkce: true,
    authorizeUrl: options.endpoints?.authorize ?? 'https://github.com/login/oauth/authorize',
    tokenUrl: options.endpoints?.token ?? 'https://github.com/login/oauth/access_token',
    authorizeParams: {},
    async profile(accessToken) {
      const body = await json(
        await fetch(userinfo, { headers: headers(accessToken) }),
        'github user',
      )
      const id = body.id === undefined ? undefined : String(body.id)
      if (!id) throw new Error('github user had no id')
      let email: string | undefined
      let verified = false
      // the email on /user is only the public one: ask for the person's real primary address
      const list = await fetch(emails, { headers: headers(accessToken) })
      if (list.ok) {
        const all = (await list.json()) as { email: string; primary: boolean; verified: boolean }[]
        const primary = all.find((e) => e.primary && e.verified)
        if (primary) {
          email = primary.email
          verified = true
        }
      }
      email ??= text(body.email)
      const name = text(body.name) ?? text(body.login)
      return {
        provider: 'github',
        id,
        ...(email && { email }),
        emailVerified: verified,
        ...(name && { name }),
        ...(text(body.avatar_url) && { avatar: text(body.avatar_url) as string }),
        raw: body,
      }
    },
  }
}
