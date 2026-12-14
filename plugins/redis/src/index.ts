import { RedisClient } from 'bun'
import { Cache, definePlugin, memoryCache, t } from 'temenos'

/** Options of `redis()`. */
export interface RedisOptions {
  /** The connection string, `redis://[:password@]host:port[/db]`. Default: the `REDIS_URL` variable. */
  url?: string
  /**
   * When `true`, an app that cannot reach Redis when it starts logs a warning and carries on with an
   * in-memory cache (nothing is shared between instances then). Default `false`: the app does not start.
   */
  optional?: boolean
  /** Put before every key, to share one Redis between apps. Default none. */
  prefix?: string
  /** How long a command may take before it counts as failed, in milliseconds. Default 1000. */
  timeout?: number
}

/** Adds one and sets the expiry on the first hit (or when a key somehow has none), in one step. */
const INCREMENT = `local n = redis.call('INCR', KEYS[1])
if n == 1 or redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`

interface Booted {
  client: RedisClient
  /** Set when `optional` and Redis has no URL or could not be reached at start. */
  fallback?: ReturnType<typeof memoryCache>
}

/** The Redis client of each app. */
const booted = new WeakMap<object, Booted>()

/**
 * Keeps the app's cache in Redis, shared by every instance: `cache.get/set/wrap/increment`, and,
 * because they count through the cache, rate limits and webhook replay protection that hold across
 * instances. Uses Bun's built-in Redis client (no dependency). A Redis that fails never fails a
 * request: the cache answers as a miss, a rate limit lets the request through, and a webhook is
 * checked against this instance's memory.
 *
 * @example
 * // src/app.ts
 * import { redis } from '@temenosjs/redis'
 *
 * export const app = createApp().use(redis({ optional: true })).use(loanModule)
 */
export const redis = definePlugin({
  name: 'redis',
  temenos: '^0',
  provides: Cache,
  options: t.Object({
    url: t.Optional(t.String({ minLength: 1 })),
    optional: t.Boolean({ default: false }),
    prefix: t.String({ default: '' }),
    timeout: t.Number({ default: 1000, minimum: 10 }),
  }),
  env: { REDIS_URL: t.Optional(t.String({ minLength: 1 })) },
  setup: ({ provide, options, env, app, logger }) => {
    const url = options.url ?? env.REDIS_URL
    if (!url && options.optional) {
      logger.warn('REDIS_URL is not set; using an in-memory cache. Set it to share the cache.')
      const fallback = memoryCache()
      provide(Cache, fallback)
      return
    }
    if (!url) {
      throw new Error(
        'redis(): no connection string. Pass redis({ url }) or set the REDIS_URL environment variable, or use redis({ optional: true }) to fall back to memory.',
      )
    }
    // commands fail at once while Redis is away, instead of queueing until it comes back
    const client = new RedisClient(url, {
      enableOfflineQueue: false,
      connectionTimeout: options.timeout * 5,
    })
    const state: Booted = { client }
    booted.set(app, state)

    const name = (key: string) => `${options.prefix}${key}`
    // The timer is cleared as soon as Redis answers: left running, every command kept a timer and a
    // closure alive for the whole timeout, thousands of them at a few thousand requests per second.
    const limited = <T>(work: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`redis: no answer within ${options.timeout} ms`)),
          options.timeout,
        )
      })
      return Promise.race([work, late]).finally(() => clearTimeout(timer))
    }

    provide(Cache, {
      async get(key) {
        if (state.fallback) return state.fallback.get(key)
        const raw = await limited(client.get(name(key)))
        return raw === null ? undefined : JSON.parse(raw)
      },
      async set(key, value, { ttl } = {}) {
        if (state.fallback) return state.fallback.set(key, value, { ...(ttl && { ttl }) })
        const json = JSON.stringify(value)
        if (json === undefined) return // undefined has no JSON form: nothing to store
        await limited(
          ttl
            ? client.set(name(key), json, 'PX', Math.ceil(ttl * 1000))
            : client.set(name(key), json),
        )
      },
      async delete(key) {
        if (state.fallback) return state.fallback.delete(key)
        await limited(client.del(name(key)))
      },
      async increment(key, { ttl }) {
        if (state.fallback) return (await state.fallback.increment?.(key, { ttl })) ?? 0
        const count = await limited(
          client.send('EVAL', [INCREMENT, '1', name(key), String(Math.max(1, Math.ceil(ttl)))]),
        )
        return Number(count)
      },
    })
  },
  onStart: async ({ app, options, logger }) => {
    const state = booted.get(app)
    if (!state) return
    try {
      // the client retries a refused connection for a long time: give up after a few timeouts
      const wait = options.timeout * 5
      await Promise.race([
        state.client.connect(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`redis: no connection within ${wait} ms`)), wait),
        ),
      ])
    } catch (error) {
      if (!options.optional) throw error
      logger.warn('redis is not reachable; using an in-memory cache until the app restarts', {
        err: error,
      })
      state.client.close()
      state.fallback = memoryCache()
    }
  },
  health: async ({ app }) => {
    const state = booted.get(app)
    if (!state || state.fallback) return // in-memory fallback: nothing to ping
    const answer = await Promise.race([
      state.client.send('PING', []),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('redis: no answer to PING')), 2000),
      ),
    ])
    return answer === 'PONG'
  },
  onStop: ({ app }) => {
    booted.get(app)?.client.close()
  },
})
