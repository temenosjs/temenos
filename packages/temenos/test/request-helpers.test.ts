import { describe, expect, it, spyOn } from 'bun:test'
import {
  cache,
  createApp,
  currentRequest,
  currentTenant,
  currentUser,
  defineEnv,
  definePlugin,
  Mail,
  mail,
  routes,
  runWithContext,
  t,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { testApp } from '../src/testing'

describe('runWithContext (public)', () => {
  it('runs code as work of the app: providers, user, tenant and a request id', async () => {
    const app = createApp()
    const result = await runWithContext(
      app,
      { user: { id: 'm1' }, tenantId: 'acme', requestId: 'script-1' },
      async () => {
        await cache.set('k', 'v')
        return {
          cached: await cache.get('k'),
          user: currentUser()?.id,
          tenant: currentTenant(),
          request: currentRequest(),
        }
      },
    )
    expect(result).toEqual({
      cached: 'v',
      user: 'm1',
      tenant: 'acme',
      request: { id: 'script-1', ip: null },
    })
  })

  it('takes just a function, with a generated request id', async () => {
    const app = createApp()
    const request = await runWithContext(app, () => currentRequest())
    expect(request?.id).toMatch(/\S+/)
    expect(request?.ip).toBeNull()
    expect(currentRequest()).toBeNull()
  })

  it("starts the app's plugins once, without logging or counting a request", async () => {
    let starts = 0
    const counter = definePlugin({
      name: 'start-counter',
      onStart() {
        starts++
      },
    })
    const app = createApp({ logger: { level: 'debug' } }).use(counter())
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await runWithContext(app, () => undefined)
      await runWithContext(app, () => undefined)
      await Bun.sleep(5) // a request line is written after the response
      expect(starts).toBe(1)
      const lines = out.mock.calls.map((c) => String(c[0]))
      expect(lines.filter((l) => l.includes('"msg":"request"'))).toEqual([])
      // the same app does log a real request
      await app.handle(new Request('http://localhost/nothing-here'))
      await Bun.sleep(5)
      expect(
        out.mock.calls.map((c) => String(c[0])).some((l) => l.includes('"msg":"request"')),
      ).toBe(true)
    } finally {
      out.mockRestore()
    }
  })

  it('throws the error of a plugin that cannot start, every time, and does not run the code', async () => {
    const started: string[] = []
    const plugin = (name: string, fail = false) =>
      definePlugin({
        name,
        temenos: '^1',
        setup: () => {
          started.push(name)
          if (fail) throw new Error('no AWS region')
        },
      })()
    const make = () =>
      createApp({ logger: { level: 'silent' } })
        .use(plugin('first'))
        .use(plugin('broken', true))
        .use(plugin('last'))
    let ran = false
    const app = make()
    for (let i = 0; i < 2; i++)
      await expect(
        runWithContext(app, () => {
          ran = true
        }),
      ).rejects.toThrow('no AWS region')
    expect(ran).toBe(false)
    expect(started).toEqual(['first', 'broken'])
    await expect(runWithContext(testApp(make()), () => 1)).rejects.toThrow('no AWS region')
  })

  it("uses a testApp's fakes when given the testApp", async () => {
    const app = createApp()
    const test = testApp(app)
    await runWithContext(test, () =>
      mail.send({ to: 'member@example.com', subject: 'Overdue', text: 'Return the book' }),
    )
    expect(test.mail.sent).toHaveLength(1)
    await test.stop()
  })

  it('refuses something that is not an app', async () => {
    await expect(runWithContext({}, () => 1)).rejects.toBeInstanceOf(TemenosConfigError)
  })

  it('the outside-a-request error points at runWithContext(app, fn)', async () => {
    expect(() => mail.send({ to: 'a@example.com', subject: 's', text: 't' })).toThrow(
      'runWithContext(app, fn)',
    )
    expect(Mail.name).toBe('Mail')
  })
})

describe('currentRequest', () => {
  const app = (trustProxy?: number) =>
    createApp({ security: { rateLimit: false, ...(trustProxy && { trustProxy }) } }).use(
      routes('/who', { public: true }).get('/', () => currentRequest()),
    )

  it('answers the request id and the client address of a real request', async () => {
    const server = app().listen(0)
    try {
      const res = await fetch(`http://localhost:${server.server?.port}/who`, {
        headers: { 'x-request-id': 'req-abc' },
      })
      const body = (await res.json()) as { id: string; ip: string | null }
      expect(body.id).toBe('req-abc')
      expect(body.ip).toMatch(/127\.0\.0\.1|::1/)
    } finally {
      await server.stop(true)
    }
  })

  it('follows trustProxy as the rate limit does', async () => {
    const server = app(1).listen(0)
    try {
      const res = await fetch(`http://localhost:${server.server?.port}/who`, {
        headers: { 'x-forwarded-for': '203.0.113.7' },
      })
      expect(((await res.json()) as { ip: string }).ip).toBe('203.0.113.7')
    } finally {
      await server.stop(true)
    }
  })

  it('is null outside a request or job', () => {
    expect(currentRequest()).toBeNull()
  })
})

describe('defineEnv reads booleans and numbers from strings', () => {
  it('t.Boolean() takes true/false/1/0 and t.Number() a numeric string', () => {
    const env = defineEnv(
      { A: t.Boolean(), B: t.Boolean(), C: t.Number(), D: t.Integer() },
      { source: { A: 'true', B: '0', C: '2.5', D: '7' } },
    )
    expect(env).toEqual({ A: true, B: false, C: 2.5, D: 7 })
  })

  it('still refuses a value that is not one', () => {
    expect(() => defineEnv({ A: t.Boolean() }, { source: { A: 'maybe' } })).toThrow(
      "A is invalid: Expected boolean (got 'maybe')",
    )
    expect(() => defineEnv({ C: t.Number() }, { source: { C: 'ten' } })).toThrow('C is invalid')
  })
})
