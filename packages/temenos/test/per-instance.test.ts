import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { Cache, createApp, definePlugin, routes } from '../src'
import { registryOf } from '../src/plugins/registry'

const quiet = { logger: { level: 'silent' } } as const
const saved = process.env.NODE_ENV
afterEach(() => {
  if (saved === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = saved
})

const build = () => createApp(quiet).use(routes('/x', { public: true }).get('/ping', () => 'pong'))

const warnings = (app: ReturnType<typeof build>) =>
  spyOn(registryOf(app)?.logger as { warn: (m: string) => void }, 'warn')

describe('state kept per instance', () => {
  it('in production, the rate limit warns once that its counters are in this process', async () => {
    const app = build()
    const warn = warnings(app)
    process.env.NODE_ENV = 'production'
    for (let i = 0; i < 3; i++) await app.handle(new Request('http://localhost/x/ping'))
    const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('Rate limit'))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('@temenosjs/redis')
  })

  it('outside production it says nothing', async () => {
    const app = build()
    const warn = warnings(app)
    process.env.NODE_ENV = 'development'
    await app.handle(new Request('http://localhost/x/ping'))
    expect(warn).not.toHaveBeenCalled()
  })

  it('stays quiet when a shared cache counts for it', async () => {
    const counts = new Map<string, number>()
    const shared = definePlugin({
      name: 'shared-cache',
      provides: Cache,
      setup: ({ provide }) =>
        provide(Cache, {
          get: async () => undefined,
          set: async () => {},
          delete: async () => {},
          increment: async (key: string) => {
            counts.set(key, (counts.get(key) ?? 0) + 1)
            return counts.get(key) as number
          },
        }),
    })
    const app = createApp(quiet)
      .use(shared())
      .use(routes('/x', { public: true }).get('/ping', () => 'pong'))
    const warn = spyOn(registryOf(app)?.logger as { warn: (m: string) => void }, 'warn')
    process.env.NODE_ENV = 'production'
    await app.handle(new Request('http://localhost/x/ping'))
    expect(warn).not.toHaveBeenCalled()
  })
})
