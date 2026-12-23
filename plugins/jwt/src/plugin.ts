import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { Elysia } from 'elysia'
import {
  calculateJwkThumbprint,
  createLocalJWKSet,
  createRemoteJWKSet,
  exportJWK,
  type JWK,
  type JWTPayload,
  jwtVerify,
  SignJWT,
} from 'jose'
import { Auth, type AuthUser, definePlugin, logger } from 'temenos'

/** The claims of a verified token, as the issuer wrote them. */
export type Claims = JWTPayload & Record<string, unknown>

export interface JwtOptions {
  /** Shared secret for HS256 tokens. Use one of `secret`, `privateKey` and `jwks`. */
  secret?: string
  /**
   * URL of the issuer's JWKS, for tokens signed with a key pair: an external identity provider, or
   * the service of your system that signs in users (its `/.well-known/jwks.json`).
   */
  jwks?: string
  /**
   * This app signs in users with a key pair (PEM, PKCS#8: EC P-256, Ed25519 or RSA): `sign()` with
   * the same key, and the app publishes its public key at `jwksPath`, so other services verify its
   * tokens with `jwt({ jwks })` and never hold a secret that could sign one.
   */
  privateKey?: string
  /**
   * Public keys (PEM) of earlier private keys, still accepted and published while their tokens run
   * out after a key change.
   */
  previousKeys?: readonly string[]
  /** Where the public keys are served with `privateKey` (default `/.well-known/jwks.json`). */
  jwksPath?: string
  /** Rejects a token whose `iss` is not this. */
  issuer?: string
  /** Rejects a token whose `aud` is not this. */
  audience?: string
  /**
   * The user a set of claims describes. Default: `sub` becomes the id, and every other claim is
   * kept, so `role` in the token is the role Temenos JS checks; a token without `sub` logs nobody in.
   * Throw to refuse a token.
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

/**
 * `sub` is the id; every other claim rides along, so a `role` claim is the role. A token without a
 * `sub` (a machine token of the same issuer, say) is nobody: it must not log in as a user with id `''`.
 */
const defaultUser = (claims: Claims): AuthUser | null => {
  const { sub, iss, aud, exp, iat, nbf, jti, ...rest } = claims
  if (typeof sub !== 'string' || sub === '') return null
  void iss
  void aud
  void exp
  void iat
  void nbf
  void jti
  return { ...rest, id: sub } as AuthUser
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

/** The JWS algorithm of a key pair. */
function algorithmOf(key: KeyObject): string {
  const type = key.asymmetricKeyType
  if (type === 'ed25519') return 'EdDSA'
  if (type === 'rsa') return 'RS256'
  if (type === 'ec') {
    const curve = key.asymmetricKeyDetails?.namedCurve
    if (curve === 'prime256v1') return 'ES256'
    if (curve === 'secp384r1') return 'ES384'
    if (curve === 'secp521r1') return 'ES512'
  }
  throw new Error(
    `jwt(): unsupported key (${type ?? 'unknown'}). Use EC P-256, Ed25519 or RSA, for example: openssl genpkey -algorithm ed25519`,
  )
}

/** A private key as `sign` uses it, with its algorithm and key id. */
interface SigningKey {
  readonly key: KeyObject
  readonly alg: string
  readonly kid: string
}

const signingKeys = new Map<string, Promise<SigningKey>>()

/** Reads a PEM private key once per value. */
function signingKey(pem: string): Promise<SigningKey> {
  let found = signingKeys.get(pem)
  if (!found) {
    found = (async () => {
      let key: KeyObject
      try {
        key = createPrivateKey(pem.replaceAll('\\n', '\n'))
      } catch {
        throw new Error(
          'jwt(): privateKey is not a PEM private key. Generate one with: openssl genpkey -algorithm ed25519',
        )
      }
      const alg = algorithmOf(key)
      const kid = await calculateJwkThumbprint(await exportJWK(createPublicKey(key)))
      return { key, alg, kid }
    })()
    signingKeys.set(pem, found)
  }
  return found
}

/** The public keys a `privateKey` app accepts and publishes: its own, then the earlier ones. */
async function publicJwks(options: JwtOptions): Promise<{ keys: JWK[] }> {
  const own = await signingKey(options.privateKey as string)
  const keys: JWK[] = [
    { ...(await exportJWK(createPublicKey(own.key))), kid: own.kid, alg: own.alg, use: 'sig' },
  ]
  for (const pem of options.previousKeys ?? []) {
    const key = createPublicKey(pem.replaceAll('\\n', '\n'))
    const jwk = await exportJWK(key)
    keys.push({ ...jwk, kid: await calculateJwkThumbprint(jwk), alg: algorithmOf(key), use: 'sig' })
  }
  return { keys }
}

/** RFC 7518 §3.2: an HS256 key is at least as long as the hash (256 bits). */
const MIN_SECRET_BYTES = 32

function keyFor(options: JwtOptions) {
  const given = [options.secret, options.jwks, options.privateKey].filter(Boolean).length
  if (given > 1) {
    throw new Error('jwt(): give one of `secret`, `privateKey` and `jwks`, not several.')
  }
  if (options.privateKey) {
    let local: Promise<ReturnType<typeof createLocalJWKSet>> | undefined
    return () => {
      local ??= publicJwks(options).then((jwks) => createLocalJWKSet(jwks))
      return local
    }
  }
  if (options.jwks) {
    const url = options.jwks
    // made on first use, so loading the app without its environment (tmn gen infra reads the env
    // schema that way) does not fail on a URL built from a variable that is not set there
    let remote: ReturnType<typeof createRemoteJWKSet> | undefined
    return () => {
      if (!remote) {
        if (!URL.canParse(url)) {
          throw new Error(
            `jwt(): jwks must be a URL, such as https://members.example/.well-known/jwks.json (got '${url}').`,
          )
        }
        remote = createRemoteJWKSet(new URL(url))
      }
      return remote
    }
  }
  if (!options.secret) {
    throw new Error(
      'jwt() needs a `secret` (HS256 tokens), a `privateKey` (this app signs with a key pair and publishes its JWKS) or a `jwks` URL (another service or an identity provider signs).',
    )
  }
  const secret = new TextEncoder().encode(options.secret)
  if (secret.byteLength < MIN_SECRET_BYTES) {
    // anyone holding one token can try secrets offline until one verifies it, then sign any user
    logger.warn(
      `jwt(): the secret is ${secret.byteLength} bytes; HS256 needs at least ${MIN_SECRET_BYTES} random bytes to resist guessing. Generate one with: openssl rand -base64 32`,
    )
  }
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

/** A verified token's claims, and whether any of them holds an object or a list. */
interface Verified {
  payload: Claims
  nested: boolean
  until: number
}

const isNested = (payload: Claims): boolean =>
  Object.values(payload).some((value) => value !== null && typeof value === 'object')

/** A copy of a claim value all the way down. Claims are JSON: objects, lists and plain values. */
function copyOf<Value>(value: Value): Value {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(copyOf) as Value
  const out: Record<string, unknown> = {}
  for (const name of Object.keys(value)) {
    const copy = copyOf((value as Record<string, unknown>)[name])
    // defined, not assigned: a claim named `__proto__` stays a plain value
    if (name === '__proto__')
      Object.defineProperty(out, name, {
        value: copy,
        writable: true,
        enumerable: true,
        configurable: true,
      })
    else out[name] = copy
  }
  return out as Value
}

/**
 * Tokens that verified, with when to stop trusting them: the token's own `exp`, or 30 seconds after
 * it was verified, whichever comes first. Only a token that passed every check is kept, so a forged
 * or expired one is checked in full each time. The 30 seconds are within what a JWKS key is cached
 * for anyway (jose keeps a key set for 10 minutes), so a removed key is honoured no longer than it
 * was before.
 */
function verifiedTokens() {
  const verified = new Map<string, Verified>()
  return {
    get(token: string): Verified | undefined {
      const found = verified.get(token)
      if (!found) return undefined
      if (Date.now() < found.until) return found
      verified.delete(token)
      return undefined
    },
    set(token: string, entry: Verified): void {
      const { payload } = entry
      const now = Date.now()
      const until = Math.min(now + VERIFIED_FOR_MS, (payload.exp as number) * 1000)
      // also refuses an `exp` that is not a number of seconds: NaN compares false
      if (!(until > now)) return
      entry.until = until
      if (verified.size >= MAX_VERIFIED) {
        // the oldest come first, and nearly all are kept for the same time: stop at the first one that is
        // still good, or every new login would walk the whole list
        for (const [key, entry] of verified) {
          if (entry.until > now) break
          verified.delete(key)
        }
        if (verified.size >= MAX_VERIFIED) verified.delete(verified.keys().next().value as string)
      }
      verified.set(token, entry)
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
  const toUser: (claims: Claims) => AuthUser | null = options.user ?? defaultUser
  const readToken = options.token ?? bearer
  const verified = verifiedTokens()
  return definePlugin({
    name: 'jwt',
    temenos: '^1',
    provides: Auth,
    // the public keys, so other services verify this app's tokens (`jwt({ jwks })`)
    ...(options.privateKey && options.jwksPath !== ''
      ? {
          routes: () =>
            new Elysia().get(
              options.jwksPath ?? '/.well-known/jwks.json',
              async ({ set }) => {
                set.headers['cache-control'] = 'public, max-age=300'
                return publicJwks(options)
              },
              { detail: { hide: true } },
            ),
        }
      : {}),
    setup: ({ provide, logger: log }) => {
      if (options.jwks && !options.audience)
        log.warn(
          'jwt({ jwks }) has no `audience`, so every token this issuer signs logs in here, also one it signed for another application. Set `audience` to the value the issuer writes in `aud` for this app (with your own sign-in service: the same `audience` in its sign() and here).',
        )
      provide(Auth, {
        async getSession(request) {
          const token = readToken(request)
          if (!token) return null
          let found = verified.get(token)
          if (!found) {
            // outside the try: a wrong jwks URL is the app's mistake, not an unknown user
            const verifyWith = await key()
            try {
              const result = await jwtVerify(token, verifyWith as never, {
                // pinned, so a token cannot choose a weaker algorithm; and it must expire
                algorithms: options.jwks || options.privateKey ? KEY_PAIR_ALGORITHMS : ['HS256'],
                requiredClaims: ['exp'],
                ...(options.issuer && { issuer: options.issuer }),
                ...(options.audience && { audience: options.audience }),
              })
              const payload = result.payload as Claims
              // a token must end: an `exp` that is not a finite number of seconds is no expiry
              if (!Number.isFinite(payload.exp)) return null
              found = { payload, nested: isNested(payload), until: 0 }
            } catch {
              // an unreadable, expired or forged token is simply nobody, not a 500
              return null
            }
            verified.set(token, found)
          }
          // a copy per request, all the way down, so a handler that changes its session (also a
          // list or an object inside it) changes no other request's. Most tokens hold plain values
          // only, and are copied in one step.
          const claims = found.nested ? copyOf(found.payload) : { ...found.payload }
          try {
            const user = toUser(claims)
            if (!user) return null
            // a socket or stream opened with the token is closed when the token expires
            const exp = found.payload.exp
            return {
              user,
              session: claims,
              ...(typeof exp === 'number' && { expiresAt: exp * 1000 }),
            }
          } catch {
            return null
          }
        },
        // bearer tokens are not sent by a browser on its own, so CSRF does not apply
        cookieBased: false,
      })
    },
  })()
}

export interface SignOptions {
  /** Shared secret. The same one `jwt({ secret })` verifies with. Give this or `privateKey`. */
  secret?: string
  /** The private key (PEM) of `jwt({ privateKey })`: the token is verifiable through its JWKS. */
  privateKey?: string
  /** How long the token is good for, as jose writes it: `'15m'`, `'7d'`. Default `'1h'`. */
  expiresIn?: string
  issuer?: string
  audience?: string
}

/**
 * Signs a token for an app that runs its own login. `sub` is the user's id; everything else in
 * `claims` is carried as-is, so a `role` claim becomes the role Temenos JS checks.
 *
 * @example
 * import { sign } from '@temenosjs/jwt'
 *
 * export const authRoutes = routes('/auth', { public: true }).post('/login', async ({ body }) => {
 *   const member = await memberService.verify(body.email, body.password)
 *   return { token: await sign({ sub: member.id, role: member.role }, { secret: env.JWT_SECRET }) }
 * })
 */
export async function sign(
  claims: Claims & { sub: string },
  options: SignOptions,
): Promise<string> {
  const pair = options.privateKey ? await signingKey(options.privateKey) : undefined
  if (!pair && !options.secret) throw new Error('sign() needs a `secret` or a `privateKey`.')
  let token = new SignJWT(claims)
    .setProtectedHeader(pair ? { alg: pair.alg, kid: pair.kid } : { alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '1h')
  if (options.issuer) token = token.setIssuer(options.issuer)
  if (options.audience) token = token.setAudience(options.audience)
  return token.sign(pair ? pair.key : new TextEncoder().encode(options.secret))
}
