import { Database } from 'bun:sqlite'
import { afterAll, describe, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { Cache, type CacheProvider, createApp, definePlugin, memoryCache } from 'temenos'
import { betterAuth, rateLimitStorage } from '../src'
import { withClientAddress } from '../src/plugin'

type AuthOptions = Parameters<typeof createAuth>[0]

async function authWith(extra: Partial<AuthOptions> = {}) {
  const auth = createAuth({
    database: new Database(':memory:'),
    emailAndPassword: { enabled: true },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL: 'http://localhost',
    // Better Auth only limits in production by default
    rateLimit: { enabled: true },
    ...extra,
  } as AuthOptions)
  await (await auth.$context).runMigrations()
  return auth
}

const cachePlugin = (provider: CacheProvider) =>
  definePlugin({
    name: 'test-cache',
    temenos: '^1',
    provides: Cache,
    setup: ({ provide }) => provide(Cache, provider),
  })()

const servers: { stop(): unknown }[] = []
afterAll(() => {
  for (const server of servers) server.stop()
})

/** An app on a real port, so the client address comes from the socket (127.0.0.1). */
async function serve(
  auth: Awaited<ReturnType<typeof authWith>>,
  options: { trustProxy?: number; cache?: CacheProvider } = {},
) {
  let app = createApp({
    logger: { level: 'silent' },
    security: { rateLimit: false, trustProxy: options.trustProxy ?? 0 },
  })
  if (options.cache) app = app.use(cachePlugin(options.cache)) as unknown as typeof app
  // Better Auth's own limiter is what is checked here, not Temenos's login limits (ADR-152)
  const running = app.use(betterAuth(auth, { rateLimit: false })).listen(0)
  servers.push(running)
  const port = running.server?.port
  return (forwardedFor?: string) =>
    fetch(`http://localhost:${port}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
      },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password-1' }),
    }).then((res) => res.status)
}

async function statuses(send: () => Promise<number>, times: number): Promise<number[]> {
  const out: number[] = []
  for (let i = 0; i < times; i++) out.push(await send())
  return out
}

describe("Better Auth's rate limits count the address Temenos sees", () => {
  it('a made-up X-Forwarded-For no longer gets a fresh limit on every request', async () => {
    const signIn = await serve(await authWith())
    let n = 0
    // Better Auth allows 3 sign-ins per 10 seconds per address
    expect(await statuses(() => signIn(`10.0.0.${n++}`), 5)).toEqual([401, 401, 401, 429, 429])
  })

  it('behind a trusted proxy, padded headers from one client do not lock out another', async () => {
    const signIn = await serve(await authWith(), { trustProxy: 1 })
    // the proxy appends the address it saw: the attacker is 6.6.6.6 whatever it writes first
    let n = 0
    const attacker = await statuses(() => signIn(`1.1.1.${n++}, 2.2.2.2, 6.6.6.6`), 5)
    expect(attacker.slice(3)).toEqual([429, 429])
    // before the fix, every request with a list in the header shared one bucket
    expect(await signIn('9.9.9.9, 10.1.1.1')).toBe(401)
    expect(await signIn('8.8.8.8')).toBe(401)
  })

  it('replaces the headers Better Auth is configured to read', () => {
    const request = new Request('http://localhost/x', {
      headers: { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8', cookie: 'a=b' },
    })
    const rewritten = withClientAddress(request, ['cf-connecting-ip', 'x-real-ip'], '9.9.9.9')
    expect(rewritten.headers.get('cf-connecting-ip')).toBe('9.9.9.9')
    expect(rewritten.headers.get('x-real-ip')).toBeNull()
    expect(rewritten.headers.get('x-forwarded-for')).toBe('5.6.7.8') // not one Better Auth reads
    expect(rewritten.headers.get('cookie')).toBe('a=b')
    // no address known: what the client wrote is dropped
    expect(
      withClientAddress(request, ['cf-connecting-ip'], null).headers.has('cf-connecting-ip'),
    ).toBe(false)
    // nothing to change: the same request
    const plain = new Request('http://localhost/x')
    expect(withClientAddress(plain, ['x-forwarded-for'], null)).toBe(plain)
  })

  it('keeps the body for Better Auth to read', async () => {
    const request = new Request('http://localhost/x', {
      method: 'POST',
      body: '{"a":1}',
      headers: { 'x-forwarded-for': '1.1.1.1' },
    })
    expect(await withClientAddress(request, ['x-forwarded-for'], '2.2.2.2').text()).toBe('{"a":1}')
  })
})

describe('rateLimitStorage()', () => {
  it('two instances sharing a cache count together', async () => {
    const shared = memoryCache()
    const options = { rateLimit: { enabled: true, customStorage: rateLimitStorage() } }
    const a = await serve(await authWith(options), { cache: shared })
    const b = await serve(await authWith(options), { cache: shared })
    // 3 per 10 seconds for one address: before, each instance allowed 3 of its own
    expect([await a(), await b(), await a(), await b()]).toEqual([401, 401, 401, 429])
  })

  it('counts in memory when the cache fails', async () => {
    const down: CacheProvider = {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      increment: async () => {
        throw new Error('down')
      },
    }
    const signIn = await serve(
      await authWith({
        rateLimit: { enabled: true, customStorage: rateLimitStorage({ prefix: 'down:' }) },
      }),
      { cache: down },
    )
    expect(await statuses(() => signIn(), 4)).toEqual([401, 401, 401, 429])
  })

  it('counts outside an app (a script) in memory', async () => {
    const storage = rateLimitStorage({ prefix: 'script:' })
    const rule = { window: 10, max: 1 }
    expect((await storage.consume('k', rule)).allowed).toBe(true)
    expect(await storage.consume('k', rule)).toEqual({ allowed: false, retryAfter: 10 })
  })
})
