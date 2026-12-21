import { createHash } from 'node:crypto'
import memjs from 'memjs'
import { Cache, definePlugin, t } from 'temenos'

/** Memcached refuses keys longer than 250 bytes or holding spaces and control characters. */
const MAX_KEY = 200

const clients = new WeakMap<object, memjs.Client>()

/**
 * Keeps the app's cache in Memcached, shared by every instance: `cache.get/set/wrap/increment`,
 * and, because they count through the cache, rate limits and webhook replay protection that hold
 * across instances. Servers come from the `MEMCACHED_SERVERS` variable (`[user:pass@]host:port`,
 * comma separated; SASL when a user is given) or the `servers` option. A server that fails never
 * fails a request: the cache answers as a miss and a rate limit lets the request through.
 *
 * Values are stored as JSON with their own expiry time, so a `ttl` below one second holds exactly;
 * the server's own expiry (whole seconds, rounded up) only cleans up.
 *
 * @example
 * // src/app.ts
 * import { memcached } from '@temenosjs/memcached'
 *
 * export const app = createApp().use(memcached({ prefix: 'library:' })).use(loanModule)
 */
export const memcached = definePlugin({
  name: 'memcached',
  temenos: '^1',
  provides: Cache,
  options: t.Object({
    servers: t.Optional(t.String({ minLength: 1 })),
    prefix: t.String({ default: '' }),
    /** How long a command may take before it counts as failed, in milliseconds. */
    timeout: t.Number({ default: 1000, minimum: 10 }),
  }),
  env: { MEMCACHED_SERVERS: t.Optional(t.String({ minLength: 1, secret: true })) },
  setup: ({ provide, options, env, app }) => {
    const servers = options.servers ?? env.MEMCACHED_SERVERS
    if (!servers) {
      throw new Error(
        'memcached(): no servers. Pass memcached({ servers }) or set the MEMCACHED_SERVERS variable (host:port, comma separated).',
      )
    }
    const client = memjs.Client.create(servers, {
      timeout: options.timeout / 1000,
      conntimeout: options.timeout / 1000,
      retries: 1,
      logger: { log: () => {} },
    })
    clients.set(app, client)

    const name = (key: string) => {
      const full = `${options.prefix}${key}`
      const safe = encodeURIComponent(full)
      return safe.length <= MAX_KEY ? safe : `h:${createHash('sha256').update(full).digest('hex')}`
    }
    // cleared as soon as memcached answers, so a command does not keep a timer alive for the timeout
    const limited = <T>(work: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`memcached: no answer within ${options.timeout} ms`)),
          options.timeout,
        )
      })
      return Promise.race([work, late]).finally(() => clearTimeout(timer))
    }

    provide(Cache, {
      async get(key) {
        const { value } = await limited(client.get(name(key)))
        if (value === null) return undefined
        const stored = JSON.parse(value.toString('utf8')) as { v: unknown; e?: number }
        if (stored.e !== undefined && stored.e <= Date.now()) return undefined
        return stored.v
      },
      async set(key, value, { ttl } = {}) {
        const envelope = JSON.stringify({ v: value, ...(ttl && { e: Date.now() + ttl * 1000 }) })
        if (envelope === undefined || JSON.stringify(value) === undefined) return
        await limited(
          client.set(name(key), envelope, ttl ? { expires: Math.ceil(ttl) } : { expires: 0 }),
        )
      },
      async delete(key) {
        await limited(client.delete(name(key)))
      },
      async increment(key, { ttl }) {
        // creates the counter at 1 with its expiry on the first hit; later hits only add one
        const { value } = await limited(
          client.increment(name(`count:${key}`), 1, {
            initial: 1,
            expires: Math.max(1, Math.ceil(ttl)),
          }),
        )
        return Number(value)
      },
      async incrementBy(key, amount, { ttl }) {
        const { value } = await limited(
          client.increment(name(`count:${key}`), amount, {
            initial: amount,
            expires: Math.max(1, Math.ceil(ttl)),
          }),
        )
        return Number(value)
      },
      async count(key) {
        const { value } = await limited(client.get(name(`count:${key}`)))
        return value === null ? 0 : Number(value.toString('utf8').trim()) || 0
      },
    })
  },
  health: async ({ app }) => {
    const client = clients.get(app)
    if (!client) return
    await Promise.race([
      client.get('temenos:health'),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('memcached: no answer')), 2000),
      ),
    ])
    return true
  },
  onStop: ({ app }) => {
    clients.get(app)?.close()
  },
})
