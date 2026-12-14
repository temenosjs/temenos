import { describe, expect, it } from 'bun:test'
import type { AnyElysia } from 'elysia'
import { cache, createApp, routes } from 'temenos'
import { redis } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379'
const quiet = {
  logger: { level: 'silent' as const },
  security: { rateLimit: { max: 2, per: '1m' as const } },
}

/** One module, written once. It never mentions Redis. */
const catalog = (computed: { n: number }) =>
  routes('/catalog', { public: true }).get('/', async () => ({
    books: await cache.wrap(`books-${crypto.randomUUID().slice(0, 4)}-fixed`, () => {
      computed.n++
      return ['Dune']
    }),
    visits: await cache.increment('visits-onoff', { ttl: 5 }).catch(() => 0),
  }))

/** The same module, with the cache plugin on, off, or on but unreachable and optional. */
const variants: [string, (a: AnyElysia) => AnyElysia][] = [
  ['no cache plugin', (a) => a],
  [
    'redis on',
    (a) => a.use(redis({ url: URL, prefix: `onoff${Math.random().toString(36).slice(2, 6)}:` })),
  ],
  [
    'redis optional and unreachable',
    (a) => a.use(redis({ url: 'redis://localhost:1', optional: true, timeout: 100 })),
  ],
  [
    'redis optional with no REDIS_URL',
    (a) => {
      const saved = process.env.REDIS_URL
      delete process.env.REDIS_URL
      try {
        return a.use(redis({ optional: true }))
      } finally {
        if (saved !== undefined) process.env.REDIS_URL = saved
      }
    },
  ],
]

describe('Redis on or off: the app code does not change', () => {
  for (const [name, withCache] of variants) {
    it(`${name}: the module answers and the rate limit holds`, async () => {
      const computed = { n: 0 }
      const app = (withCache(createApp(quiet) as unknown as AnyElysia) as AnyElysia).use(
        catalog(computed) as never,
      )
      const get = async () => app.handle(new Request('http://localhost/catalog'))
      const first = await get()
      expect(first.status).toBe(200)
      expect(((await first.json()) as Json).books).toEqual(['Dune'])
      expect((await get()).status).toBe(200)
      expect((await get()).status).toBe(429) // 2 per minute, on or off
      await (app as unknown as { stop(): Promise<void> }).stop?.()
    })
  }
})
