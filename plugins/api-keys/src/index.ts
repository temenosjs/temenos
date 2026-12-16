import { createHash, randomBytes } from 'node:crypto'
import { Auth, type AuthUser, definePlugin } from 'temenos'

/** What your lookup answers for a key it knows. */
export interface ApiKeyRecord {
  /** Who the key acts as. At least `id`; a `role` is what `role` routes check. */
  user: AuthUser
  /** After this the key is refused, even if the lookup still finds it. */
  expiresAt?: Date | number | null
}

export interface ApiKeysOptions {
  /**
   * Finds a key by the SHA-256 hash of the key (hex, what `hashApiKey` returns). Answer `null` for
   * a key you do not know or that was revoked. `tmn add api-keys` writes this against your database.
   */
  find: (hash: string) => Promise<ApiKeyRecord | null | undefined> | ApiKeyRecord | null | undefined
  /** Keys start with `<prefix>_`; anything else is nobody, without a lookup. Default `tmn`. */
  prefix?: string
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

/** The key a request carries: `Authorization: Bearer <key>` or `X-API-Key: <key>`. */
const keyOf = (request: Request): string | undefined => {
  const header = request.headers.get('authorization')
  if (header) {
    const [scheme, value] = header.split(' ')
    if (scheme?.toLowerCase() === 'bearer' && value) return value
  }
  return request.headers.get('x-api-key') ?? undefined
}

/**
 * Logs in a caller by API key, for scripts and other services. The key (`Authorization: Bearer`
 * or `X-API-Key`) is hashed and looked up with your `find`; the record's `user` is the logged-in
 * user, so `role` routes work. No routes are mounted: you create and revoke keys in your own code.
 * A key is not a cookie, so the CSRF checks do not apply.
 *
 * One Auth provider per app: this replaces `@temenosjs/oauth` or `@temenosjs/jwt` rather than joining them.
 *
 * @example
 * // src/app.ts (`tmn add api-keys` writes findApiKey, createApiKey and revokeApiKey)
 * import { apiKeys } from '@temenosjs/api-keys'
 * import { findApiKey } from './auth/api-keys'
 *
 * export const app = createApp().use(apiKeys({ find: findApiKey })).use(loanModule)
 */
export function apiKeys(options: ApiKeysOptions) {
  const prefix = `${options.prefix ?? 'tmn'}_`
  return definePlugin({
    name: 'api-keys',
    temenos: '^1',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        async getSession(request) {
          const key = keyOf(request)
          if (!key?.startsWith(prefix) || key.length > 200) return null
          let record: ApiKeyRecord | null | undefined
          try {
            record = await options.find(hashApiKey(key))
          } catch {
            return null // a lookup that fails logs nobody in
          }
          if (!record) return null
          if (record.expiresAt != null && new Date(record.expiresAt).getTime() <= Date.now())
            return null
          return { user: record.user }
        },
        cookieBased: false,
      }),
  })()
}
