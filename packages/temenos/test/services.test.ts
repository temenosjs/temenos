import { afterEach, describe, expect, it } from 'bun:test'
import {
  Cache,
  cache,
  createApp,
  definePlugin,
  Mail,
  mail,
  routes,
  Sms,
  Storage,
  sms,
  storage,
} from '../src'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const quiet = { logger: { level: 'silent' as const } }
const call = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
) => {
  const r = await app.handle(new Request(`http://localhost${path}`))
  return { status: r.status, body: (await r.json()) as Json }
}

/** A handler that runs `fn` and reports the result or the error message. */
const probe = (fn: () => Promise<unknown>) => async () => {
  try {
    return { ok: await fn() }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

const mailPlugin = (name: string, sent: unknown[]) =>
  definePlugin({
    name,
    provides: Mail,
    setup: ({ provide }) =>
      provide(Mail, {
        send: async (message) => {
          sent.push(message)
          return { id: `${name}-1` }
        },
      }),
  })

const nodeEnv = process.env.NODE_ENV

describe('service proxies', () => {
  afterEach(() => {
    if (nodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = nodeEnv
  })

  it('forward calls to the installed provider and return its result', async () => {
    const sent: unknown[] = []
    const app = createApp(quiet)
      .use(mailPlugin('resend', sent)())
      .use(
        routes('/m', { public: true }).get(
          '/',
          probe(() => mail.send({ to: 'a@b.co', subject: 'Due' })),
        ),
      )
    expect((await call(app, '/m')).body).toEqual({ ok: { id: 'resend-1' } })
    expect(sent).toEqual([{ to: 'a@b.co', subject: 'Due' }])
  })

  it('call the provider as a method (this is the provider)', async () => {
    const seen: unknown[] = []
    const store = new Map<string, unknown>()
    const cachePlugin = definePlugin({
      name: 'memory-cache',
      provides: Cache,
      setup: ({ provide }) =>
        provide(Cache, {
          get: async (key) => store.get(key),
          set: async (key, value, options) => {
            seen.push(options)
            store.set(key, value)
          },
          delete: async (key) => void store.delete(key),
        }),
    })
    const app = createApp(quiet)
      .use(cachePlugin())
      .use(
        routes('/c', { public: true }).get(
          '/',
          probe(async () => {
            await cache.set('k', { n: 1 }, { ttl: 60 })
            const value = await cache.get('k')
            await cache.delete('k')
            return { value, after: (await cache.get('k')) ?? null }
          }),
        ),
      )
    expect((await call(app, '/c')).body).toEqual({ ok: { value: { n: 1 }, after: null } })
    expect(seen).toEqual([{ ttl: 60 }])
  })

  it('say what to install when no provider is there', async () => {
    process.env.NODE_ENV = 'production' // outside production, mail with no provider is printed
    const app = createApp(quiet).use(
      routes('/m', { public: true }).get(
        '/',
        probe(() => mail.send({ to: 'a@b.co', subject: 's' })),
      ),
    )
    const { error } = (await call(app, '/m')).body
    expect(error).toContain('mail.send() needs a Mail provider, but none is installed.')
    expect(error).toContain('app.use(resend(')
    expect(error).toContain('.use() order')
  })

  it('name the right service for each proxy', async () => {
    process.env.NODE_ENV = 'production' // outside production, sms with no provider is printed
    const app = createApp(quiet).use(
      routes('/s', { public: true })
        .get(
          '/sms',
          probe(() => sms.send({ to: '+919876543210', template: 't' })),
        )
        .get(
          '/storage',
          probe(() => storage.get('k')),
        )
        .get(
          '/cache',
          probe(() => cache.get('k')),
        ),
    )
    expect((await call(app, '/s/sms')).body.error).toContain('sms.send() needs a Sms provider')
    expect((await call(app, '/s/storage')).body.error).toContain(
      'storage.get() needs a Storage provider',
    )
    expect((await call(app, '/s/cache')).body.error).toContain('cache.get() needs a Cache provider')
  })

  it('reject (not throw) so .catch() works', async () => {
    const outcome = await mail.send({ to: 'a@b.co', subject: 's' }).then(
      () => 'resolved',
      (error: Error) => error.message,
    )
    expect(outcome).toContain('outside a request or job')
  })

  it('explain when called outside a request', async () => {
    await expect(sms.send({ to: '+919876543210', template: 't' })).rejects.toThrow(
      'sms.send() was called outside a request or job',
    )
  })

  it('each app uses its own provider', async () => {
    const a: unknown[] = []
    const b: unknown[] = []
    const send = () => probe(() => mail.send({ to: 'x@y.z', subject: 's' }))
    const one = createApp(quiet)
      .use(mailPlugin('resend', a)())
      .use(routes('/m', { public: true }).get('/', send()))
    const two = createApp(quiet)
      .use(mailPlugin('ses', b)())
      .use(routes('/m', { public: true }).get('/', send()))
    expect((await call(one, '/m')).body).toEqual({ ok: { id: 'resend-1' } })
    expect((await call(two, '/m')).body).toEqual({ ok: { id: 'ses-1' } })
    expect([a.length, b.length]).toEqual([1, 1])
  })

  it('can be swapped: the provider is looked up on every call', async () => {
    const app = createApp(quiet).use(
      routes('/m', { public: true }).get(
        '/',
        probe(() => mail.send({ to: 'a@b.co', subject: 's' })),
      ),
    )
    const providers = (await import('../src/plugins/registry')).registryOf(app)?.providers
    providers?.set('Mail', {
      plugin: 'fake-1',
      implementation: { send: async () => ({ id: 'one' }) },
    })
    expect((await call(app, '/m')).body).toEqual({ ok: { id: 'one' } })
    providers?.set('Mail', {
      plugin: 'fake-2',
      implementation: { send: async () => ({ id: 'two' }) },
    })
    expect((await call(app, '/m')).body).toEqual({ ok: { id: 'two' } })
  })

  it('say so when the provider lacks a method', async () => {
    const partial = definePlugin({
      name: 'half-storage',
      provides: Storage,
      setup: ({ provide }) => provide(Storage, { put: async () => ({ key: 'k' }) } as never),
    })
    const app = createApp(quiet)
      .use(partial())
      .use(
        routes('/s', { public: true }).get(
          '/',
          probe(() => storage.signedUrl('k')),
        ),
      )
    expect((await call(app, '/s')).body.error).toBe(
      "The Storage provider 'half-storage' does not implement storage.signedUrl(). Use a provider that does, or avoid that method.",
    )
  })

  it('the provider plugin and a missing one fail differently from a broken provider', async () => {
    const broken = definePlugin({
      name: 'broken-sms',
      provides: Sms,
      setup: ({ provide }) =>
        provide(Sms, {
          send: async () => {
            throw new Error('gateway down')
          },
        }),
    })
    const app = createApp(quiet)
      .use(broken())
      .use(
        routes('/s', { public: true }).get(
          '/',
          probe(() => sms.send({ to: '+919876543210', template: 't' })),
        ),
      )
    expect((await call(app, '/s')).body).toEqual({ error: 'gateway down' })
  })
})
