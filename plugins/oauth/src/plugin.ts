import { createHash, randomBytes } from 'node:crypto'
import { Elysia } from 'elysia'
import {
  Auth,
  type AuthUser,
  BadRequestException,
  definePlugin,
  ForbiddenException,
  logger,
  NotFoundException,
  t,
  UnauthorizedException,
} from 'temenos'
import type { OAuthProfile, OAuthProvider } from './providers'
import { readCookie, seal, setCookie, unseal } from './session'

export interface OAuthOptions {
  /** The providers people can sign in with: `[google(), github()]`. */
  providers: OAuthProvider[]
  /**
   * Turns who signed in into your user: find or create the member in your own table and return the
   * `AuthUser` (at least `id`; `role` when you use roles). Return `null` to refuse this person
   * (answers 403). What you return is kept in the session cookie, so keep it small.
   */
  onLogin: (profile: OAuthProfile) => Promise<AuthUser | null> | AuthUser | null
  /**
   * Where the app lives, e.g. `https://library.example.com`. Default: `APP_URL`. Outside production
   * the address of the request is used when neither is set; in production one of them is required.
   */
  baseUrl?: string
  /** Where the routes are served. Default `/auth`. */
  prefix?: string
  /** Where a person lands after signing in, unless the login link says otherwise. Default `/`. */
  redirectTo?: string
  /** How long a login lasts. Default 7 days. */
  sessionTtl?: number
  /** Name of the session cookie. Default `temenos_session`. */
  cookieName?: string
}

/**
 * A redirect target that stays on this site: `/path`, never `//host` or `/\host`. Backslashes,
 * spaces and control characters are refused anywhere: a browser drops tabs and newlines from a URL
 * and reads `\` as `/`, so `/\t/evil.example` would land on another site. What comes back can be
 * written in a `Location` header as it is: characters outside ASCII are percent-encoded, and a
 * value that cannot be encoded is refused.
 */
const local = (value: string | null | undefined): string | undefined => {
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value) || /[\\\s\p{Cc}]/u.test(value))
    return undefined
  try {
    return value.replace(/[^\x21-\x7e]+/g, (text) => encodeURIComponent(text))
  } catch {
    // half of a surrogate pair: no address has it
    return undefined
  }
}

/** What a provider says about a failure, short enough for one log line. */
const said = (error: unknown, description: unknown) =>
  [error, description]
    .filter((part) => typeof part === 'string' && part)
    .join(': ')
    .slice(0, 300)

const b64 = (bytes: Buffer) => bytes.toString('base64url')

/**
 * Signs people in with Google or GitHub and keeps them signed in with a signed cookie.
 *
 * Serves `GET {prefix}/{provider}/login`, `GET {prefix}/{provider}/callback` and `POST {prefix}/logout`.
 * The session is stateless: an HMAC-signed, HttpOnly, SameSite=Lax cookie (secret in `SESSION_SECRET`,
 * 32 characters or more) holding the user your `onLogin` returned, so it cannot be revoked before it
 * expires (change the secret to sign everyone out). Because it is a cookie, the CSRF checks apply to
 * unsafe requests. Provider credentials come from `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and
 * `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`, or the provider's options.
 *
 * @example
 * // src/app.ts
 * import { github, google, oauth } from '@temenosjs/oauth'
 *
 * export const app = createApp()
 *   .use(oauth({
 *     providers: [google(), github()],
 *     onLogin: async (profile) => {
 *       const member = await memberService.findOrCreate(profile.provider, profile.id, profile.email)
 *       return { id: member.id, role: member.role }
 *     },
 *   }))
 *   .use(loanModule)
 */
export function oauth(options: OAuthOptions) {
  const names = options.providers.map((p) => p.name)
  if (new Set(names).size !== names.length || names.length === 0) {
    throw new Error('oauth(): give each provider once, and at least one.')
  }
  const prefix = (options.prefix ?? '/auth').replace(/\/$/, '')
  const cookieName = options.cookieName ?? 'temenos_session'
  const flowCookie = `${cookieName}_flow`
  const ttl = options.sessionTtl ?? 7 * 24 * 3600
  // set when the plugin starts: the secret and credentials are read from the environment then
  let secret = ''
  let credentials: Record<string, { clientId: string; clientSecret: string }> = {}

  const origin = (request: Request) =>
    // `||`: an empty APP_URL (a line of .env left blank) is no address
    (options.baseUrl || process.env.APP_URL || new URL(request.url).origin).replace(/\/$/, '')
  const secure = (request: Request) => origin(request).startsWith('https:')
  const callback = (request: Request, provider: string) =>
    `${origin(request)}${prefix}/${provider}/callback`
  const find = (name: string) => {
    const provider = options.providers.find((p) => p.name === name)
    if (!provider) throw new NotFoundException('Unknown sign-in provider')
    return provider
  }

  return definePlugin({
    name: 'oauth',
    temenos: '^1',
    provides: Auth,
    env: {
      SESSION_SECRET: t.String({ minLength: 32, secret: true }),
      GOOGLE_CLIENT_ID: t.Optional(t.String({ minLength: 1 })),
      GOOGLE_CLIENT_SECRET: t.Optional(t.String({ minLength: 1, secret: true })),
      GITHUB_CLIENT_ID: t.Optional(t.String({ minLength: 1 })),
      GITHUB_CLIENT_SECRET: t.Optional(t.String({ minLength: 1, secret: true })),
    },
    routes: () =>
      // a plain Elysia instance: these paths are the login, so they must not require one
      new Elysia({ prefix })
        .get('/:provider/login', ({ params, query, request }) => {
          const provider = find(params.provider)
          const creds = credentials[provider.name]
          if (!creds) throw new NotFoundException('Sign-in provider is not configured')
          const state = b64(randomBytes(24))
          const verifier = b64(randomBytes(48))
          const url = new URL(provider.authorizeUrl)
          url.searchParams.set('client_id', creds.clientId)
          url.searchParams.set('redirect_uri', callback(request, provider.name))
          url.searchParams.set('response_type', 'code')
          url.searchParams.set('scope', provider.scopes.join(' '))
          url.searchParams.set('state', state)
          for (const [k, v] of Object.entries(provider.authorizeParams)) url.searchParams.set(k, v)
          if (provider.pkce) {
            url.searchParams.set(
              'code_challenge',
              b64(createHash('sha256').update(verifier).digest()),
            )
            url.searchParams.set('code_challenge_method', 'S256')
          }
          const flow = seal(
            {
              state,
              verifier,
              provider: provider.name,
              redirect: local((query as Record<string, string>).redirect),
              exp: Date.now() + 10 * 60_000,
            },
            secret,
          )
          const headers = new Headers({ location: url.toString(), 'cache-control': 'no-store' })
          headers.append(
            'set-cookie',
            setCookie(flowCookie, flow, { path: prefix, maxAge: 600, secure: secure(request) }),
          )
          return new Response(null, { status: 302, headers })
        })
        .get('/:provider/callback', async ({ params, query, request }) => {
          const provider = find(params.provider)
          const creds = credentials[provider.name]
          if (!creds) throw new NotFoundException('Sign-in provider is not configured')
          const q = query as Record<string, string | undefined>
          const flow = unseal<{
            state: string
            verifier: string
            provider: string
            redirect?: string
            exp: number
          }>(readCookie(request, flowCookie), secret)
          if (q.error) {
            // pressing Cancel is `access_denied`; anything else is a mistake in the app's settings.
            // Only for a sign-in this browser started, so made-up addresses do not fill the log
            if (q.error !== 'access_denied' && flow && q.state === flow.state) {
              logger.warn(`oauth: ${provider.name} refused the sign-in`, {
                provider: provider.name,
                reason: said(q.error, q.error_description),
              })
            }
            throw new UnauthorizedException('Sign-in was cancelled or refused', {
              code: 'OAUTH_DENIED',
            })
          }
          if (
            !flow ||
            flow.provider !== provider.name ||
            !q.state ||
            q.state !== flow.state ||
            !q.code
          ) {
            throw new BadRequestException('Sign-in could not be verified; start again', {
              code: 'OAUTH_STATE_INVALID',
            })
          }
          let profile: OAuthProfile
          try {
            const body = new URLSearchParams({
              client_id: creds.clientId,
              client_secret: creds.clientSecret,
              code: q.code,
              redirect_uri: callback(request, provider.name),
              grant_type: 'authorization_code',
              ...(provider.pkce && { code_verifier: flow.verifier }),
            })
            const response = await fetch(provider.tokenUrl, {
              method: 'POST',
              headers: {
                accept: 'application/json',
                'content-type': 'application/x-www-form-urlencoded',
              },
              body,
              signal: AbortSignal.timeout(10_000),
            })
            const token = (await response.json().catch(() => ({}))) as {
              access_token?: string
              error?: string
              error_description?: string
            }
            // some providers answer 200 with an `error` field
            if (!response.ok || token.error || !token.access_token) {
              const reason = said(token.error, token.error_description) || 'no access token'
              throw new Error(`token exchange answered ${response.status}: ${reason}`)
            }
            profile = await provider.profile(token.access_token, provider.options.endpoints)
          } catch (error) {
            // the person only sees "Sign-in failed", so say here what to fix (a wrong secret, say)
            logger.warn(`oauth: signing in with ${provider.name} failed`, {
              provider: provider.name,
              reason: error instanceof Error ? error.message : String(error),
            })
            throw new UnauthorizedException('Sign-in failed', {
              code: 'OAUTH_EXCHANGE_FAILED',
              cause: error,
            })
          }
          const user = await options.onLogin(profile)
          if (!user)
            throw new ForbiddenException('This account may not sign in', { code: 'OAUTH_REFUSED' })
          const session = seal({ user, exp: Date.now() + ttl * 1000 }, secret)
          const headers = new Headers({
            location: flow.redirect ?? local(options.redirectTo) ?? '/',
            'cache-control': 'no-store',
          })
          const on = secure(request)
          headers.append(
            'set-cookie',
            setCookie(cookieName, session, { path: '/', maxAge: ttl, secure: on }),
          )
          headers.append(
            'set-cookie',
            setCookie(flowCookie, '', { path: prefix, maxAge: 0, secure: on }),
          )
          return new Response(null, { status: 302, headers })
        })
        .post('/logout', ({ request }) => {
          const headers = new Headers()
          headers.append(
            'set-cookie',
            setCookie(cookieName, '', { path: '/', maxAge: 0, secure: secure(request) }),
          )
          return new Response(null, { status: 204, headers })
        }),
    setup: ({ provide, env }) => {
      // the redirect address sent to the provider and the Secure flag of the cookies come from
      // the app's address: in production that is configured, never taken from a request
      if (process.env.NODE_ENV === 'production' && !options.baseUrl && !process.env.APP_URL)
        throw new Error(
          'oauth(): set APP_URL (or the baseUrl option) to the public address of the app, such as https://library.example.com. In production the sign-in addresses and the Secure flag of the session cookie are not taken from the request.',
        )
      secret = env.SESSION_SECRET
      const all = env as Record<string, string | undefined>
      credentials = {}
      for (const provider of options.providers) {
        const clientId = provider.options.clientId ?? all[provider.envNames.clientId]
        const clientSecret = provider.options.clientSecret ?? all[provider.envNames.clientSecret]
        if (!clientId || !clientSecret) {
          throw new Error(
            `oauth(): ${provider.name} needs ${provider.envNames.clientId} and ${provider.envNames.clientSecret} (or the provider's clientId and clientSecret options).`,
          )
        }
        credentials[provider.name] = { clientId, clientSecret }
      }
      provide(Auth, {
        getSession(request) {
          const session = unseal<{ user: AuthUser; exp: number }>(
            readCookie(request, cookieName),
            secret,
          )
          return session ? { user: session.user } : null
        },
        // a cookie: this is what turns the CSRF checks on
        cookieBased: true,
      })
    },
  })()
}
