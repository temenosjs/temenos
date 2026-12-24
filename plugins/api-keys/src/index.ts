import { createHash, randomBytes } from 'node:crypto'
import {
  Auth,
  type AuthUser,
  currentUser,
  definePlugin,
  ForbiddenException,
  type RouteGuard,
  UnauthorizedException,
} from 'temenos'

/** What your lookup answers for a key it knows. */
export interface ApiKeyRecord<Data = unknown> {
  /** Who the key acts as. At least `id`; a `role` is what `role` routes check. */
  user: AuthUser
  /**
   * After this the key is refused, even if the lookup still finds it. A value that cannot be read
   * as a date (an empty string, a column in another format) counts as expired.
   */
  expiresAt?: Date | number | null
  /** The key's own id (for audit logs and "last used"), when you keep one. */
  id?: string | null
  /**
   * The tenant (workspace, organization) the key belongs to. The request works for it, and a
   * request for another tenant (`createApp({ tenant })`, such as `tenantFromPath`) is refused with
   * `403 TENANT_MISMATCH`.
   */
  tenant?: string | null
  /** What the key may do, such as `['loans:read']`. `requireScope()` checks them. */
  scopes?: readonly string[] | null
  /** Anything else your handlers need from the key, such as the environment it is pinned to. */
  data?: Data
}

/** The API key of the current request, as `currentApiKey()` and `apiKeyOf(user)` give it. */
export interface ApiKey<Data = unknown> {
  /** The prefix the key matched, without `_`: `sk_live` for `sk_live_…`. */
  prefix: string
  /** The record's `id`, or `null`. */
  id: string | null
  /** The tenant the key belongs to, which is also the request's, or `null`. */
  tenant: string | null
  /** The record's `scopes`; empty when it had none. */
  scopes: readonly string[]
  /** The record's `data`. */
  data: Data | undefined
}

/** What `find` is told besides the hash. */
export interface ApiKeyLookup {
  /** The prefix the key matched, without `_`, so test and live keys can be told apart. */
  prefix: string
}

export interface ApiKeysOptions<Data = unknown> {
  /**
   * Finds a key by the SHA-256 hash of the key (hex, what `hashApiKey` returns). Answer `null` for
   * a key you do not know or that was revoked. `tmn add api-keys` writes this against your database.
   */
  find: (
    hash: string,
    lookup: ApiKeyLookup,
  ) => Promise<ApiKeyRecord<Data> | null | undefined> | ApiKeyRecord<Data> | null | undefined
  /**
   * Keys start with `<prefix>_`; anything else is not a key of this plugin, without a lookup.
   * Several are allowed, such as `['sk_live', 'sk_test']`. Default `tmn`.
   */
  prefix?: string | readonly string[]
}

/** A new key and its hash. Show `key` to the person once; store only `hash`. */
export interface GeneratedKey {
  key: string
  hash: string
}

/** The hash a key is stored and looked up by. SHA-256 is enough: a key is 256 random bits, not a password. */
export const hashApiKey = (key: string): string => createHash('sha256').update(key).digest('hex')

/**
 * Makes a key: `<prefix>_` and 32 random bytes in base64url. Only `hash` is for storage; the key
 * itself cannot be recovered from it, so it is shown to the person once.
 */
export function generateApiKey(prefix = 'tmn'): GeneratedKey {
  const key = `${prefix}_${randomBytes(32).toString('base64url')}`
  return { key, hash: hashApiKey(key) }
}

/** The bearer token of a request, which may or may not be a key. */
const bearerOf = (request: Request): string | undefined => {
  const header = request.headers.get('authorization')
  if (!header) return undefined
  const [scheme, value] = header.split(' ')
  return scheme?.toLowerCase() === 'bearer' && value ? value : undefined
}

/** Whether `expiresAt` leaves the key usable now. A value that is not a readable date does not. */
const usable = (expiresAt: unknown): boolean => {
  if (expiresAt == null) return true
  const until =
    expiresAt instanceof Date
      ? expiresAt.getTime()
      : typeof expiresAt === 'number' || typeof expiresAt === 'string'
        ? new Date(expiresAt).getTime()
        : Number.NaN
  // NaN compares false: an unreadable date is an expired key
  return until > Date.now()
}

const PREFIX = /^[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*$/

/** The key info is kept on the user object under a private key, so a copy of the user drops it. */
const KEY = Symbol.for('temenos.apiKey')

/** The API key `user` logged in with, or `null` for a user who came another way (a session cookie). */
export function apiKeyOf<Data = unknown>(user: AuthUser | null | undefined): ApiKey<Data> | null {
  return ((user as { [KEY]?: ApiKey<Data> } | null | undefined)?.[KEY] ??
    null) as ApiKey<Data> | null
}

/** The API key of the current request, or `null` when the caller did not use one. */
export function currentApiKey<Data = unknown>(): ApiKey<Data> | null {
  return apiKeyOf<Data>(currentUser())
}

/**
 * A `guard` that needs every one of `scopes` on the caller's API key (`403 MISSING_SCOPE`
 * otherwise). Scopes limit keys: a user who logged in another way (a browser session) passes, and
 * the route's `role` and other guards still apply to them.
 *
 * @example
 * routes('/v1/loans', { guard: requireScope('loans:write') })
 */
export function requireScope(...scopes: string[]): RouteGuard {
  return ({ user }) => {
    if (!user) throw new UnauthorizedException()
    const key = apiKeyOf(user)
    if (!key) return
    const missing = scopes.filter((scope) => !key.scopes.includes(scope))
    if (missing.length)
      throw new ForbiddenException(`This API key needs the scope ${missing.join(', ')}`, {
        code: 'MISSING_SCOPE',
      })
  }
}

/**
 * Logs in a caller by API key, for scripts and other services. The key (`Authorization: Bearer`
 * or `X-API-Key`) is hashed and looked up with your `find`; the record's `user` is the logged-in
 * user, so `role` routes work. No routes are mounted: you create and revoke keys in your own code.
 * A key is not a cookie, so the CSRF checks do not apply.
 *
 * It works alongside another Auth provider (`@temenosjs/better-auth`, `@temenosjs/oauth`,
 * `@temenosjs/jwt`): a request with a key of one of its prefixes, or any `X-API-Key`, is answered
 * by this plugin alone, whatever other credential comes with it; every other request goes to the
 * next provider (ADR-131). A bearer key is read before `X-API-Key`.
 *
 * The record's `tenant`, `scopes` and `data` come through to the request: `currentApiKey()` in a
 * handler, `apiKeyOf(user)` in a guard, `requireScope()` as a guard.
 *
 * @example
 * // src/app.ts (`tmn add api-keys` writes findApiKey, createApiKey and revokeApiKey)
 * import { apiKeys } from '@temenosjs/api-keys'
 * import { findApiKey } from './auth/api-keys'
 *
 * export const app = createApp()
 *   .use(betterAuth(auth))
 *   .use(apiKeys({ find: findApiKey, prefix: ['sk_live', 'sk_test'] }))
 *   .use(loanModule)
 */
export function apiKeys<Data = unknown>(options: ApiKeysOptions<Data>) {
  const given = options.prefix ?? 'tmn'
  const list = (typeof given === 'string' ? [given] : [...given]).map((p) => p.replace(/_+$/, ''))
  if (list.length === 0) throw new Error('apiKeys(): prefix needs at least one value')
  for (const p of list)
    if (!PREFIX.test(p))
      throw new Error(`apiKeys(): prefix '${p}' may only have letters, digits, '_' and '-'`)
  // the longest first, so `sk_test_…` matches `sk_test` rather than `sk`
  const prefixes = list.sort((a, b) => b.length - a.length)
  const matched = (key: string) => prefixes.find((p) => key.startsWith(`${p}_`))
  /**
   * The key a request carries: a bearer token with one of the prefixes, else the `X-API-Key`
   * header. One of them, never both: a bearer token that is no key of ours belongs to another
   * provider, and is not read once `X-API-Key` is there.
   */
  const keyOf = (request: Request): { key: string; prefix: string | undefined } | undefined => {
    const bearer = bearerOf(request)
    const prefix = bearer === undefined ? undefined : matched(bearer)
    if (bearer !== undefined && prefix !== undefined) return { key: bearer, prefix }
    const header = request.headers.get('x-api-key')
    return header ? { key: header, prefix: matched(header) } : undefined
  }
  return definePlugin({
    name: 'api-keys',
    temenos: '^1',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        // a key of ours, or anything in X-API-Key: this plugin answers, even when it is refused
        claims(request) {
          return keyOf(request) !== undefined
        },
        async getSession(request) {
          const found = keyOf(request)
          if (!found || found.key.length > 200) return null
          const prefix = found.prefix
          if (prefix === undefined) return null
          let record: ApiKeyRecord<Data> | null | undefined
          try {
            record = await options.find(hashApiKey(found.key), { prefix })
          } catch {
            return null // a lookup that fails logs nobody in
          }
          // a record with no user id logs nobody in (it would be a user every check reads as `''`)
          if (!record || typeof record.user?.id !== 'string' || record.user.id === '') return null
          if (!usable(record.expiresAt)) return null
          const info: ApiKey<Data> = {
            prefix,
            id: record.id ?? null,
            tenant: record.tenant ?? null,
            scopes: Object.freeze([...(record.scopes ?? [])]),
            data: record.data,
          }
          const user = { ...record.user }
          Object.defineProperty(user, KEY, { value: Object.freeze(info), enumerable: false })
          // a socket or stream opened with the key is closed when the key expires
          const ends = record.expiresAt == null ? Number.NaN : new Date(record.expiresAt).getTime()
          return { user, tenant: info.tenant, ...(Number.isFinite(ends) && { expiresAt: ends }) }
        },
        cookieBased: false,
      }),
  })()
}
