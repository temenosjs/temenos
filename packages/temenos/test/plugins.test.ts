import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { Elysia } from 'elysia'
import { Auth, createApp, definePlugin, ErrorTracker, Mail, provider, routes, Sms, t } from '../src'
import { defineCommand } from '../src/cli'
import { checkHealth, registryOf, stopPlugins } from '../src/plugins/registry'
import { TEMENOS_VERSION } from '../src/version'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const call = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init?: RequestInit,
) => {
  const r = await app.handle(new Request(`http://localhost${path}`, init))
  const text = await r.text()
  let body: Json = text
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: r.status, body }
}
const quiet = { logger: { level: 'silent' as const } }

describe('definePlugin: definition', () => {
  it('checks the name', () => {
    expect(() => definePlugin({ name: 'Razorpay' })).toThrow('lower-case')
    expect(() => definePlugin({ name: '1pay' })).toThrow('lower-case')
    expect(() => definePlugin({ name: 'pg-boss' })).not.toThrow()
  })

  it('every field except name is optional', () => {
    const plugin = definePlugin({ name: 'empty' })()
    expect(plugin.pluginMeta).toMatchObject({
      name: 'empty',
      provides: [],
      tables: [],
      events: {},
      commands: [],
    })
  })

  it('exposes what the plugin adds, for tmn add and tooling', () => {
    process.env.PAY_KEY = 'k-123456'
    const Payment = { table: 'payments' }
    const sync = defineCommand({ name: 'sync', summary: 'Sync payments', run: () => undefined })
    const meta = definePlugin({
      name: 'pay',
      temenos: '^0.0',
      env: { PAY_KEY: t.String({ secret: true }) },
      provides: Sms,
      tables: [Payment],
      events: { PaymentCaptured: 'pay.payment.captured' },
      commands: [sync],
      setup: ({ provide }) => provide(Sms, { send: async () => undefined }),
    })().pluginMeta
    delete process.env.PAY_KEY
    expect(meta).toEqual({
      name: 'pay',
      temenos: '^0.0',
      provides: ['Sms'],
      env: [{ name: 'PAY_KEY', secret: true }],
      tables: [Payment],
      events: { PaymentCaptured: 'pay.payment.captured' },
      commands: [sync],
    })
  })
})

describe('definePlugin: version check', () => {
  it('accepts a range the installed version satisfies', () => {
    expect(() => definePlugin({ name: 'ok', temenos: `>=${TEMENOS_VERSION}` })()).not.toThrow()
  })

  it('refuses a plugin that needs another version, with the fix', () => {
    expect(() => definePlugin({ name: 'future', temenos: '^99.0' })()).toThrow(
      `Plugin 'future' needs temenos ^99.0 but ${TEMENOS_VERSION} is installed. Upgrade temenos`,
    )
  })
})

describe('definePlugin: options', () => {
  const plugin = definePlugin({
    name: 'opts',
    options: t.Object({
      currency: t.String({ default: 'INR' }),
      prefix: t.String({ default: '/payments' }),
      retries: t.Number(),
    }),
    routes: (options) => routes(options.prefix, { public: true }).get('/', () => options),
  })

  it('applies defaults and serves routes under the chosen prefix', async () => {
    const app = createApp(quiet).use(plugin({ retries: 3 }))
    expect((await call(app, '/payments')).body).toEqual({
      currency: 'INR',
      prefix: '/payments',
      retries: 3,
    })
    const moved = createApp(quiet).use(plugin({ retries: 1, prefix: '/pay', currency: 'USD' }))
    expect((await call(moved, '/pay')).body).toMatchObject({ currency: 'USD' })
    expect((await call(moved, '/payments')).status).toBe(404)
  })

  it('reports a missing or wrong option with its name', () => {
    expect(() => plugin()).toThrow("Plugin 'opts': invalid options. retries: is required")
    expect(() => plugin({ retries: 'x' as never })).toThrow('retries: Expected number')
  })

  it('rejects an option it does not know, listing the known ones', () => {
    expect(() => plugin({ retries: 1, prefx: '/x' } as never)).toThrow(
      "unknown option 'prefx'. Known options: currency, prefix, retries",
    )
  })

  it('refuses options when the plugin declares none', () => {
    expect(() => definePlugin({ name: 'none' })({ a: 1 } as never)).toThrow('takes no options')
  })
})

describe('definePlugin: environment', () => {
  afterEach(() => {
    delete process.env.SECRET_PLUGIN_KEY
  })

  it('validates and passes the plugin env, secrets hidden', async () => {
    process.env.SECRET_PLUGIN_KEY = 'super-secret-9999'
    let seen = ''
    const plugin = definePlugin({
      name: 'envy',
      env: { SECRET_PLUGIN_KEY: t.String({ secret: true }) },
      setup: ({ env }) => {
        seen = env.SECRET_PLUGIN_KEY
      },
      routes: () => routes('/e', { public: true }).get('/', () => 'ok'),
    })
    await call(createApp(quiet).use(plugin()), '/e')
    expect(seen).toBe('super-secret-9999')
  })

  it('stops startup and lists the missing variable', () => {
    const exit = spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit called')
    }) as never)
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const plugin = definePlugin({ name: 'needs-env', env: { SECRET_PLUGIN_KEY: t.String() } })
      expect(() => plugin()).toThrow('exit called')
      expect(error.mock.calls.flat().join('\n')).toContain('SECRET_PLUGIN_KEY is required')
    } finally {
      exit.mockRestore()
      error.mockRestore()
    }
  })
})

describe('contracts and providers', () => {
  const sent: string[] = []
  const smsPlugin = definePlugin({
    name: 'fake-sms',
    provides: Sms,
    setup: ({ provide }) =>
      provide(Sms, {
        send: async ({ to }) => {
          sent.push(to)
          return undefined
        },
      }),
  })

  it('a provider registers through ctx.provide in setup, before the first request is served', async () => {
    const app = createApp(quiet)
      .use(smsPlugin())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    await call(app, '/x')
    const provider = registryOf(app)?.providers.get('Sms')
    expect(provider?.plugin).toBe('fake-sms')
    const sms = provider?.implementation as {
      send: (m: { to: string; template: string }) => Promise<unknown>
    }
    await sms.send({ to: '+91', template: 't' })
    expect(sent).toEqual(['+91'])
  })

  it('an Auth provider plugin logs users in', async () => {
    const auth = definePlugin({
      name: 'fake-auth',
      provides: Auth,
      setup: ({ provide }) =>
        provide(Auth, {
          getSession: (request) => {
            const id = request.headers.get('x-user')
            return id ? { user: { id } } : null
          },
        }),
    })
    const app = createApp(quiet)
      .use(auth())
      .use(routes('/me').get('/', ({ user }) => ({ id: user.id })))
    expect((await call(app, '/me')).status).toBe(401)
    expect((await call(app, '/me', { headers: { 'x-user': 'u1' } })).body).toEqual({ id: 'u1' })
  })

  it('fails when a plugin declares a contract but never provides it', async () => {
    const lazy = definePlugin({ name: 'lazy', provides: Mail, setup: () => {} })
    const app = createApp(quiet)
      .use(lazy())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    expect((await call(app, '/x')).status).toBe(500)
    expect(registryOf(app)?.providers.has('Mail')).toBe(false)
  })

  it('refuses ctx.provide for a contract the plugin did not declare', async () => {
    const sneaky = definePlugin({
      name: 'sneaky',
      setup: ({ provide }) => provide(Mail, { send: async () => undefined }),
    })
    const app = createApp(quiet)
      .use(sneaky())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    expect((await call(app, '/x')).status).toBe(500)
  })

  it('refuses two providers for one contract', async () => {
    const mk = (name: string) =>
      definePlugin({
        name,
        provides: Mail,
        setup: ({ provide }) => provide(Mail, { send: async () => undefined }),
      })
    const app = createApp(quiet)
      .use(mk('resend')())
      .use(mk('ses')())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    expect((await call(app, '/x')).status).toBe(500)
    expect(registryOf(app)?.providers.get('Mail')?.plugin).toBe('resend')
  })

  it('an ErrorTracker provider receives unexpected errors with the request id', async () => {
    const captured: { error: unknown; context: Record<string, unknown> | undefined }[] = []
    const tracker = definePlugin({
      name: 'tracker',
      provides: ErrorTracker,
      setup: ({ provide }) =>
        provide(ErrorTracker, {
          capture: (error, context) => void captured.push({ error, context }),
        }),
    })
    const app = createApp(quiet)
      .use(tracker())
      .use(
        routes('/boom', { public: true }).get('/', () => {
          throw new Error('db down')
        }),
      )
    await call(app, '/boom', { headers: { 'x-request-id': 'req-77' } })
    expect(captured).toHaveLength(1)
    const first = captured[0] as { error: Error; context: Record<string, unknown> | undefined }
    expect(first.error.message).toBe('db down')
    expect(first.context).toMatchObject({ status: 500, requestId: 'req-77' })
  })
})

describe('lifecycle', () => {
  const log: string[] = []
  const mk = (name: string, extra: Partial<Parameters<typeof definePlugin>[0]> = {}) =>
    definePlugin({
      name,
      setup: () => void log.push(`${name}:setup`),
      onStart: () => void log.push(`${name}:start`),
      onStop: () => void log.push(`${name}:stop`),
      ...extra,
    })

  it('starts plugins in .use() order, once, and stops them in reverse', async () => {
    log.length = 0
    const app = createApp(quiet)
      .use(mk('a')())
      .use(mk('b')())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    await Promise.all([call(app, '/x'), call(app, '/x'), call(app, '/x')])
    expect(log).toEqual(['a:setup', 'a:start', 'b:setup', 'b:start'])
    await stopPlugins(registryOf(app) as never)
    expect(log.slice(4)).toEqual(['b:stop', 'a:stop'])
  })

  it('starts on listen too, and app.stop() runs onStop in reverse', async () => {
    log.length = 0
    const app = createApp(quiet).use(mk('c')()).use(mk('d')())
    app.listen(0)
    await Bun.sleep(30)
    expect(log).toEqual(['c:setup', 'c:start', 'd:setup', 'd:start'])
    await app.stop()
    await Bun.sleep(10)
    expect(log.slice(4)).toEqual(['d:stop', 'c:stop'])
  })

  it('a plugin added twice is refused', async () => {
    const app = createApp(quiet)
      .use(mk('dup')())
      .use(mk('dup')())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    expect((await call(app, '/x')).status).toBe(500)
  })

  it('apps keep separate plugin state, even with one plugin object', async () => {
    log.length = 0
    const shared = mk('shared')()
    const one = createApp(quiet)
      .use(shared)
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    const two = createApp(quiet)
      .use(shared)
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    await call(one, '/x')
    await call(two, '/x')
    expect(log.filter((l) => l === 'shared:setup')).toHaveLength(2)
  })

  it('keeps stopping when one onStop throws', async () => {
    log.length = 0
    const bad = mk('bad', {
      onStop: () => {
        throw new Error('nope')
      },
    })
    const app = createApp(quiet)
      .use(mk('ok1')())
      .use(bad())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    await call(app, '/x')
    await stopPlugins(registryOf(app) as never)
    expect(log).toContain('ok1:stop')
  })

  it('reports health checks of started plugins', async () => {
    const app = createApp(quiet)
      .use(mk('up', { health: () => true })())
      .use(
        mk('down', {
          health: () => {
            throw new Error('refused')
          },
        })(),
      )
      .use(mk('flag', { health: () => false })())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    await call(app, '/x')
    expect(await checkHealth(registryOf(app) as never)).toEqual([
      { plugin: 'up', ok: true },
      { plugin: 'down', ok: false, error: 'refused' },
      { plugin: 'flag', ok: false },
    ])
  })
})

describe('jobs and plugin routes', () => {
  it("mounts the plugin's jobs (Elysia plugins) and routes", async () => {
    const jobPlugin = new Elysia({ name: 'a-job' }).get('/job-probe', () => 'job')
    const plugin = definePlugin({
      name: 'withjobs',
      jobs: [jobPlugin],
      routes: () => routes('/w', { public: true }).get('/', () => 'w'),
    })
    const app = createApp(quiet).use(plugin())
    expect((await call(app, '/w')).body).toBe('w')
    expect((await call(app, '/job-probe')).body).toBe('job')
  })
})

describe('provider(): reading a contract from a plugin', () => {
  /** Each app's provider tags what it sent, so the test can see which one answered. */
  const sentBy: string[] = []
  const smsPlugin = (name: string) =>
    definePlugin({
      name,
      provides: Sms,
      setup: ({ provide }) =>
        provide(Sms, {
          send: async () => {
            sentBy.push(name)
            return undefined
          },
        }),
    })
  const sends = (name: string) =>
    createApp(quiet)
      .use(smsPlugin(name)())
      .use(
        routes('/who', { public: true }).get('/', async () => {
          await provider(Sms).send({ to: '+91', template: 't' })
          return 'sent'
        }),
      )

  afterEach(() => {
    sentBy.length = 0
  })

  it('gives the implementation of the app handling the request', async () => {
    expect((await call(sends('sms-a'), '/who')).body).toBe('sent')
    expect(sentBy).toEqual(['sms-a'])
  })

  it('two apps in one process keep their own provider', async () => {
    const first = sends('sms-a')
    const second = sends('sms-b')
    await call(first, '/who')
    await call(second, '/who')
    expect(sentBy).toEqual(['sms-a', 'sms-b'])
  })

  it('says which contract is missing when no plugin provides it', async () => {
    const app = createApp(quiet).use(
      routes('/who', { public: true }).get('/', () => {
        try {
          provider(Mail)
          return 'found'
        } catch (error) {
          return (error as Error).message
        }
      }),
    )
    expect((await call(app, '/who')).body).toMatch(/No Mail provider is installed/)
  })

  it('outside a request or job it says where to call it', () => {
    expect(() => provider(Sms)).toThrow(/belongs to no app/)
  })
})
