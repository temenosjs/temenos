import { createRemoteJWKSet, type JWTPayload, jwtVerify, SignJWT } from 'jose'
import { Auth, type AuthUser, definePlugin } from 'temenos'

/** The claims of a verified token, as the issuer wrote them. */
export type Claims = JWTPayload & Record<string, unknown>

export interface JwtOptions {
  /** Shared secret for HS256 tokens. Use this or `jwks`, not both. */
  secret?: string
  /** URL of the issuer's JWKS, for tokens signed with a key pair (an external identity provider). */
  jwks?: string
  /** Rejects a token whose `iss` is not this. */
  issuer?: string
  /** Rejects a token whose `aud` is not this. */
  audience?: string
  /**
   * The user a set of claims describes. Default: `sub` becomes the id, and every other claim is
   * kept, so `role` in the token is the role Temenos checks.
   */
  user?: (claims: Claims) => AuthUser
  /** How tokens arrive. Default: the `Authorization: Bearer` header. */
  token?: (request: Request) => string | null | undefined
}

const bearer = (request: Request): string | null => {
  const header = request.headers.get('authorization')
  if (!header) return null
  const [scheme, value] = header.split(' ')
  return scheme?.toLowerCase() === 'bearer' && value ? value : null
}

/** `sub` is the id; every other claim rides along, so a `role` claim is the role. */
const defaultUser = (claims: Claims): AuthUser => {
  const { sub, iss, aud, exp, iat, nbf, jti, ...rest } = claims
  void iss
  void aud
  void exp
  void iat
  void nbf
  void jti
  return { ...rest, id: String(sub ?? '') } as AuthUser
}

/** Signature algorithms accepted from an identity provider's key pair; never `none`, never a shared-secret one. */
const KEY_PAIR_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
]

function keyFor(options: JwtOptions) {
  if (options.jwks) {
    const remote = createRemoteJWKSet(new URL(options.jwks))
    return () => remote
  }
  if (!options.secret) {
    throw new Error(
      'jwt() needs a `secret` (for HS256 tokens) or a `jwks` URL (for an identity provider that signs with a key pair).',
    )
  }
  const secret = new TextEncoder().encode(options.secret)
  // imported once: handing jose the raw bytes imports a new key for every token it verifies
  let imported: Promise<CryptoKey | Uint8Array> | undefined
  return () => {
    imported ??= crypto.subtle
      .importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
      .catch(() => secret)
    return imported
  }
}

/** How long a verified token is taken on trust before it is verified again. */
const VERIFIED_FOR_MS = 30_000
/** Tokens remembered at most; past this the oldest is forgotten. */
const MAX_VERIFIED = 10_000

/**
 * Tokens that verified, with when to stop trusting them: the token's own `exp`, or 30 seconds after
 * it was verified, whichever comes first. Only a token that passed every check is kept, so a forged
 * or expired one is checked in full each time. The 30 seconds are within what a JWKS key is cached
 * for anyway (jose keeps a key set for 10 minutes), so a removed key is honoured no longer than it
 * was before.
 */
function verifiedTokens() {
  const verified = new Map<string, { payload: Claims; until: number }>()
  return {
    get(token: string): Claims | undefined {
      const found = verified.get(token)
      if (!found) return undefined
      if (Date.now() < found.until) return found.payload
      verified.delete(token)
      return undefined
    },
    set(token: string, payload: Claims): void {
      const now = Date.now()
      const until = Math.min(now + VERIFIED_FOR_MS, (payload.exp as number) * 1000)
      if (!(until > now)) return
      if (verified.size >= MAX_VERIFIED) {
        for (const [key, entry] of verified) {
          if (entry.until <= now) verified.delete(key)
        }
        if (verified.size >= MAX_VERIFIED) verified.delete(verified.keys().next().value as string)
      }
      verified.set(token, { payload, until })
    },
  }
}

/**
 * Logs users in from a JWT: a bearer token is verified, and its claims become the user.
 *
 * Use `secret` for tokens this app signs itself, or `jwks` for an identity provider that signs
 * with a key pair — then key rotation is handled for you. Nothing is mounted: a JWT provider has
 * no routes of its own, so an app that issues its own tokens writes a login route and calls
 * `sign()`.
 *
 * @example
 * // src/app.ts
 * import { jwt } from '@temenosjs/jwt'
 * export const app = createApp().use(jwt({ secret: env.JWT_SECRET })).use(memberRoutes)
 *
 * // an identity provider instead
 * app.use(jwt({ jwks: 'https://issuer.example.com/.well-known/jwks.json', issuer, audience }))
 */
export function jwt(options: JwtOptions) {
  const key = keyFor(options)
  const toUser = options.user ?? defaultUser
  const readToken = options.token ?? bearer
  const verified = verifiedTokens()
  return definePlugin({
    name: 'jwt',
    temenos: '^1',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        async getSession(request) {
          const token = readToken(request)
          if (!token) return null
          let payload = verified.get(token)
          if (!payload) {
            try {
              const result = await jwtVerify(token, (await key()) as never, {
                // pinned, so a token cannot choose a weaker algorithm; and it must expire
                algorithms: options.jwks ? KEY_PAIR_ALGORITHMS : ['HS256'],
                requiredClaims: ['exp'],
                ...(options.issuer && { issuer: options.issuer }),
                ...(options.audience && { audience: options.audience }),
              })
              payload = result.payload as Claims
            } catch {
              // an unreadable, expired or forged token is simply nobody, not a 500
              return null
            }
            verified.set(token, payload)
          }
          // a copy per request, so a handler that changes its session changes no other request's
          const claims = { ...payload }
          try {
            return { user: toUser(claims), session: claims }
          } catch {
            return null
          }
        },
        // bearer tokens are not sent by a browser on its own, so CSRF does not apply
        cookieBased: false,
      }),
  })()
}

export interface SignOptions {
  /** Shared secret. The same one `jwt({ secret })` verifies with. */
  secret: string
  /** How long the token is good for, as jose writes it: `'15m'`, `'7d'`. Default `'1h'`. */
  expiresIn?: string
  issuer?: string
  audience?: string
}

/**
 * Signs a token for an app that runs its own login. `sub` is the user's id; everything else in
 * `claims` is carried as-is, so a `role` claim becomes the role Temenos checks.
 *
 * @example
 * import { sign } from '@temenosjs/jwt'
 *
 * export const authRoutes = routes('/auth', { public: true }).post('/login', async ({ body }) => {
 *   const member = await memberService.verify(body.email, body.password)
 *   return { token: await sign({ sub: member.id, role: member.role }, { secret: env.JWT_SECRET }) }
 * })
 */
export function sign(claims: Claims & { sub: string }, options: SignOptions): Promise<string> {
  let token = new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '1h')
  if (options.issuer) token = token.setIssuer(options.issuer)
  if (options.audience) token = token.setAudience(options.audience)
  return token.sign(new TextEncoder().encode(options.secret))
}
