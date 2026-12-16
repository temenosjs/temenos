import { Cache, definePlugin, t } from 'temenos'

/** Thrown when the Cloudflare API refuses a request. */
export class CloudflareKvError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Cloudflare's error code, when the answer had one. */
    readonly code?: number,
  ) {
    super(message)
    this.name = 'CloudflareKvError'
  }
}

/** KV refuses an expiry shorter than 60 seconds. */
const MIN_TTL = 60

/**
 * Keeps the app's cache in Cloudflare Workers KV, through its REST API (no SDK): `cache.get/set/wrap`.
 * The token is read from `CLOUDFLARE_API_TOKEN` (needs the Workers KV Storage read and write
 * permissions); `accountId` and `namespaceId` are options.
 *
 * What KV is: eventually consistent (a write or delete can take a minute or more to show in other
 * locations), limited to one write per second to the same key, and the REST API shares Cloudflare's
 * general API rate limits. It suits a low-traffic cache of values that change rarely. It has no
 * atomic counter, so this provider has no `increment`: rate limits, idempotency and webhook replay
 * protection stay per instance (the app warns about that in production). Use `@temenosjs/redis` or
 * `@temenosjs/memcached` when you need shared counters.
 *
 * Values are stored as JSON with their own expiry time, so a `ttl` below the 60 second KV minimum
 * still holds exactly.
 *
 * @example
 * // src/app.ts
 * import { cloudflareKv } from '@temenosjs/cloudflare-kv'
 *
 * export const app = createApp()
 *   .use(cloudflareKv({ accountId: 'a1b2…', namespaceId: 'c3d4…' }))
 *   .use(catalogModule)
 */
export const cloudflareKv = definePlugin({
  name: 'cloudflare-kv',
  temenos: '^1',
  provides: Cache,
  options: t.Object({
    accountId: t.String({ minLength: 1 }),
    namespaceId: t.String({ minLength: 1 }),
    prefix: t.String({ default: '' }),
    /** Where the API lives. Default `https://api.cloudflare.com/client/v4`. */
    apiBase: t.String({ default: 'https://api.cloudflare.com/client/v4' }),
    /** How long a request may take, in milliseconds. */
    timeout: t.Number({ default: 5000, minimum: 10 }),
  }),
  env: { CLOUDFLARE_API_TOKEN: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    const base = `${options.apiBase.replace(/\/$/, '')}/accounts/${encodeURIComponent(options.accountId)}/storage/kv/namespaces/${encodeURIComponent(options.namespaceId)}`
    const url = (key: string) => `${base}/values/${encodeURIComponent(`${options.prefix}${key}`)}`
    const call = (target: string, init: RequestInit) =>
      fetch(target, {
        ...init,
        headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, ...init.headers },
        signal: AbortSignal.timeout(options.timeout),
      })
    const fail = async (response: Response, what: string): Promise<never> => {
      const body = (await response.json().catch(() => ({}))) as {
        errors?: { code?: number; message?: string }[]
      }
      const first = body.errors?.[0]
      throw new CloudflareKvError(
        `cloudflare-kv: ${what} failed with ${response.status}${first?.message ? `: ${first.message}` : ''}`,
        response.status,
        first?.code,
      )
    }

    provide(Cache, {
      async get(key) {
        const response = await call(url(key), { method: 'GET' })
        if (response.status === 404) return undefined // a key KV does not hold
        if (!response.ok) return fail(response, 'read')
        const stored = (await response.json()) as { v: unknown; e?: number }
        if (stored.e !== undefined && stored.e <= Date.now()) return undefined
        return stored.v
      },
      async set(key, value, { ttl } = {}) {
        if (JSON.stringify(value) === undefined) return // undefined has no JSON form
        const body = JSON.stringify({ v: value, ...(ttl && { e: Date.now() + ttl * 1000 }) })
        const query = ttl ? `?expiration_ttl=${Math.max(MIN_TTL, Math.ceil(ttl))}` : ''
        const response = await call(`${url(key)}${query}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body,
        })
        if (!response.ok) await fail(response, 'write')
      },
      async delete(key) {
        const response = await call(url(key), { method: 'DELETE' })
        if (!response.ok && response.status !== 404) await fail(response, 'delete')
      },
    })
  },
  health: async ({ options, env }) => {
    const response = await fetch(
      `${options.apiBase.replace(/\/$/, '')}/accounts/${encodeURIComponent(options.accountId)}/storage/kv/namespaces/${encodeURIComponent(options.namespaceId)}/keys?limit=1`,
      {
        headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
        signal: AbortSignal.timeout(2000),
      },
    )
    return response.ok
  },
})
