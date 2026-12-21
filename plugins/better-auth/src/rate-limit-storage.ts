import { cache } from 'temenos'

/** What Better Auth's `rateLimit.customStorage` asks for (better-auth 1.7). */
export interface BetterAuthRateLimitStorage {
  consume(
    key: string,
    rule: { window: number; max: number },
  ): Promise<{ allowed: boolean; retryAfter: number | null }>
}

/** Counts kept in this process when the app's cache cannot be reached. */
const local = new Map<string, { count: number; until: number }>()

function countLocally(key: string, window: number): number {
  const now = Date.now()
  if (local.size > 10_000) {
    for (const [k, entry] of local) if (entry.until <= now) local.delete(k)
  }
  const entry = local.get(key)
  if (!entry || entry.until <= now) {
    local.set(key, { count: 1, until: now + window * 1000 })
    return 1
  }
  entry.count++
  return entry.count
}

/**
 * Better Auth's rate limit counters in the app's cache (`cache.increment`), so every instance of the
 * app counts together when the cache is Redis or Memcached (ADR-154). Better Auth keeps them in
 * each process's memory by default: with three instances, a client got three times the limit.
 *
 * A fixed window per address and path, as Better Auth's own `secondary-storage` mode counts. When
 * the cache fails, counting goes on in this process's memory rather than letting every request in.
 *
 * @example
 * // src/auth/auth.ts
 * import { betterAuth as createAuth } from 'better-auth'
 * import { rateLimitStorage } from '@temenosjs/better-auth'
 *
 * export const auth = createAuth({
 *   database: pool,
 *   emailAndPassword: { enabled: true },
 *   rateLimit: { customStorage: rateLimitStorage() },
 * })
 */
export function rateLimitStorage(options: { prefix?: string } = {}): BetterAuthRateLimitStorage {
  const prefix = options.prefix ?? 'better-auth:rate:'
  return {
    async consume(key, rule) {
      const window = Math.max(1, Math.ceil(rule.window))
      let count: number
      try {
        count = await cache.increment(`${prefix}${key}`, { ttl: window })
      } catch {
        // no app around the call (a script), or the cache is down: still count, in this process
        count = countLocally(`${prefix}${key}`, window)
      }
      return count <= rule.max
        ? { allowed: true, retryAfter: null }
        : { allowed: false, retryAfter: window }
    },
  }
}
