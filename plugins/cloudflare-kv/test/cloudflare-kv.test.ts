import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { Cache } from 'temenos'
import { cacheContract, startProvider } from 'temenos/testing/contracts'
import { CloudflareKvError, cloudflareKv } from '../src'

/**
 * A stand-in for the Cloudflare KV REST API, written from its documentation. There is no emulator:
 * this proves the requests match the documented shape (paths, auth, query, status codes), not that
 * real Cloudflare accepts them.
 */
const TOKEN = 'test-token'
const store = new Map<string, { body: string; expires?: number }>()
const seen: { method: string; path: string; query: string; contentType: string | null }[] = []
let failWith: number | undefined
let server: ReturnType<typeof Bun.serve>

const ENV_PATH = '/client/v4/accounts/acct/storage/kv/namespaces/ns'
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeAll(() => {
  process.env.CLOUDFLARE_API_TOKEN = TOKEN
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      seen.push({
        method: request.method,
        path: url.pathname,
        query: url.search,
        contentType: request.headers.get('content-type'),
      })
      if (request.headers.get('authorization') !== `Bearer ${TOKEN}`) {
        return json(403, {
          success: false,
          errors: [{ code: 10000, message: 'Authentication error' }],
        })
      }
      if (failWith) {
        return json(failWith, { success: false, errors: [{ code: 9999, message: 'boom' }] })
      }
      if (!url.pathname.startsWith(`${ENV_PATH}/values/`)) {
        return url.pathname === `${ENV_PATH}/keys`
          ? json(200, { success: true, result: [] })
          : json(404, { success: false, errors: [{ code: 7003, message: 'no route' }] })
      }
      const key = decodeURIComponent(url.pathname.slice(`${ENV_PATH}/values/`.length))
      if (request.method === 'PUT') {
        const ttl = url.searchParams.get('expiration_ttl')
        if (ttl && Number(ttl) < 60) {
          return json(400, {
            success: false,
            errors: [{ code: 10033, message: 'expiration_ttl too small' }],
          })
        }
        store.set(key, {
          body: await request.text(),
          ...(ttl && { expires: Date.now() + Number(ttl) * 1000 }),
        })
        return json(200, { success: true, errors: [], messages: [], result: {} })
      }
      const held = store.get(key)
      if (held?.expires && held.expires <= Date.now()) store.delete(key)
      if (request.method === 'GET') {
        return held && store.has(key)
          ? new Response(held.body, { headers: { 'content-type': 'application/octet-stream' } })
          : json(404, { success: false, errors: [{ code: 10009, message: 'key not found' }] })
      }
      if (request.method === 'DELETE') {
        const existed = store.delete(key)
        return existed
          ? json(200, { success: true, errors: [], messages: [], result: {} })
          : json(404, { success: false, errors: [{ code: 10009, message: 'key not found' }] })
      }
      return json(405, { success: false, errors: [] })
    },
  })
})
afterAll(() => server.stop(true))

const make = (extra: Record<string, unknown> = {}) =>
  cloudflareKv({
    accountId: 'acct',
    namespaceId: 'ns',
    apiBase: `http://localhost:${server.port}/client/v4`,
    ...extra,
  })

describe('@temenosjs/cloudflare-kv against a stand-in for the KV REST API', () => {
  cacheContract('cloudflare-kv', () => startProvider(make(), Cache))

  it('has no increment: KV has no atomic operations', async () => {
    const { provider, stop } = await startProvider(make(), Cache)
    expect(provider.increment).toBeUndefined()
    await stop()
  })

  it('sends the documented requests', async () => {
    const { provider, stop } = await startProvider(make({ prefix: 'lib:' }), Cache)
    seen.length = 0
    await provider.set('fine/ünï 1', { member: 7 }, { ttl: 5 })
    await provider.get('fine/ünï 1')
    await provider.delete('fine/ünï 1')
    const encoded = encodeURIComponent('lib:fine/ünï 1')
    expect(seen.map((s) => `${s.method} ${s.path.replace(ENV_PATH, '')}${s.query}`)).toEqual([
      `PUT /values/${encoded}?expiration_ttl=60`, // KV's minimum, the envelope holds the 5 s
      `GET /values/${encoded}`,
      `DELETE /values/${encoded}`,
    ])
    expect(seen[0]?.contentType).toBe('application/octet-stream')
    await stop()
  })

  it('writes no expiry when no ttl is given', async () => {
    const { provider, stop } = await startProvider(make(), Cache)
    seen.length = 0
    await provider.set('forever', 1)
    expect(seen[0]?.query).toBe('')
    await stop()
  })

  it('throws a CloudflareKvError with the status and code on a refusal', async () => {
    const { provider, stop } = await startProvider(make(), Cache)
    failWith = 500
    try {
      const error = (await provider.get('x').catch((e) => e)) as CloudflareKvError
      expect(error).toBeInstanceOf(CloudflareKvError)
      expect(error.status).toBe(500)
      expect(error.code).toBe(9999)
      await expect(provider.set('x', 1)).rejects.toBeInstanceOf(CloudflareKvError)
      await expect(provider.delete('x')).rejects.toBeInstanceOf(CloudflareKvError)
    } finally {
      failWith = undefined
      await stop()
    }
  })
})
