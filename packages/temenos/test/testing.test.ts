import { afterEach, describe, expect, it } from 'bun:test'
import {
  Auth,
  cache,
  createApp,
  currentUser,
  definePlugin,
  Mail,
  mail,
  routes,
  sms,
  storage,
  t,
} from '../src'
import { testApp, testModule } from '../src/testing'

const loans = routes('/loans', { tag: 'Loans' })
  .get('/', ({ user }) => ({ who: user.id }))
  .post(
    '/',
    async ({ body }) => {
      await mail.send({ to: 'ann@example.com', subject: `Borrowed ${body.bookId}` })
      await sms.send({ to: '+919876543210', template: 'borrowed' })
      return { ok: true }
    },
    { body: t.Object({ bookId: t.String() }) },
  )
  .get('/open', () => ({ me: currentUser()?.id ?? null }), { public: true })
  .get('/admin', () => 'secret', { role: 'admin' })

describe('testApp', () => {
  const app = createApp().use(loans)
  const tt = testApp(app)

  it('anonymous client gets 401, logged-in client gets data', async () => {
    expect((await tt.client.loans.get()).status).toBe(401)
    const res = await tt.as('u1').loans.get()
    expect(res.status).toBe(200)
    expect(res.data).toEqual({ who: 'u1' })
  })

  it('as() accepts a user object with a role', async () => {
    expect((await tt.as({ id: 'u1', role: 'member' } as never).loans.admin.get()).status).toBe(403)
    expect((await tt.as({ id: 'a1', role: 'admin' } as never).loans.admin.get()).status).toBe(200)
  })

  it('records mail and sms in memory', async () => {
    const res = await tt.as('u1').loans.post({ bookId: 'b1' })
    expect(res.status).toBe(201)
    expect(tt.mail.sent).toEqual([{ to: 'ann@example.com', subject: 'Borrowed b1' }])
    expect(tt.sms.sent).toHaveLength(1)
    tt.mail.clear()
    expect(tt.mail.sent).toHaveLength(0)
  })

  it('raw request can log in too', async () => {
    const res = await tt.request('/loans/open', { user: 'u9' })
    expect(await res.json()).toEqual({ me: 'u9' })
    expect(await (await tt.request('/loans/open')).json()).toEqual({ me: null })
  })

  it('typed client keeps route types', async () => {
    const res = await tt.as('u1').loans.post({ bookId: 'x' })
    // @ts-expect-error bookId must be a string
    await tt.as('u1').loans.post({ bookId: 1 })
    expect(res.data).toEqual({ ok: true })
  })
})

describe('overrides', () => {
  it('replace a fake or a plugin provider', async () => {
    const sentBy: string[] = []
    const custom = {
      async send() {
        sentBy.push('custom')
        return undefined
      },
    }
    const realMail = definePlugin({
      name: 'real-mail',
      provides: Mail,
      setup: (ctx) =>
        ctx.provide(Mail, {
          async send() {
            sentBy.push('real')
            return undefined
          },
        }),
    })
    const app = createApp().use(realMail()).use(loans)
    const tt = testApp(app, { overrides: [[Mail, custom]] })
    await tt.as('u1').loans.post({ bookId: 'b' })
    expect(sentBy).toEqual(['custom'])
    expect(tt.mail.sent).toHaveLength(0)
  })

  it('fakes win over a real provider plugin', async () => {
    const sentBy: string[] = []
    const realMail = definePlugin({
      name: 'real-mail',
      provides: Mail,
      setup: (ctx) =>
        ctx.provide(Mail, {
          async send() {
            sentBy.push('real')
            return undefined
          },
        }),
    })
    const tt = testApp(createApp().use(realMail()).use(loans))
    await tt.as('u1').loans.post({ bookId: 'b' })
    expect(sentBy).toEqual([])
    expect(tt.mail.sent).toHaveLength(1)
  })
})

describe('fakes', () => {
  it('cache honours ttl and delete', async () => {
    const tt = testApp(createApp())
    await tt.cache.set('a', 1)
    await tt.cache.set('b', 2, { ttl: 0 })
    await tt.cache.delete('c')
    expect(await tt.cache.get('a')).toBe(1)
    expect(await tt.cache.get('b')).toBeUndefined()
  })
  it('storage keeps files', async () => {
    const tt = testApp(createApp())
    const { key } = await tt.storage.put(new Uint8Array([1, 2]), { folder: 'covers' })
    expect(key).toMatch(/^covers\//)
    expect((await tt.storage.get(key))?.size).toBe(2)
    await tt.storage.delete(key)
    expect(await tt.storage.get(key)).toBeNull()
    expect(await tt.storage.signedUrl('k')).toContain('k')
  })
  it('queue records jobs and runs them on demand', async () => {
    const tt = testApp(createApp())
    const seen: unknown[] = []
    await tt.queue.process('remind', (p) => void seen.push(p))
    await tt.queue.add('remind', { id: 1 }, { key: 'k1' })
    await tt.queue.add('remind', { id: 2 })
    await tt.queue.add('other', {})
    expect(tt.queue.scheduled('remind')).toHaveLength(2)
    expect(tt.queue.scheduled({ name: 'other' })).toHaveLength(1)
    await tt.queue.cancel('k1')
    await tt.queue.run('remind')
    expect(seen).toEqual([{ id: 2 }])
    await expect(tt.queue.run('missing')).rejects.toThrow(/No handler/)
    await tt.queue.schedule('remind', '0 6 * * *', { timezone: 'UTC' })
    expect(tt.queue.cron).toHaveLength(1)
  })
  it('services reach the fakes via the proxies', async () => {
    const tt = testApp(
      createApp().use(
        routes('/c').get(
          '/',
          async () => {
            await cache.set('k', 'v')
            const f = await storage.put(new Uint8Array([1]))
            return { v: await cache.get('k'), key: f.key }
          },
          { public: true },
        ),
      ),
    )
    const res = await tt.client.c.get()
    expect((res.data as { v: string }).v).toBe('v')
    expect(tt.storage.files.size).toBe(1)
  })
})

describe('testModule', () => {
  it('tests one module with a fixed user', async () => {
    const tt = testModule(loans, { user: { id: 'u7' } })
    expect((await tt.client.loans.get()).data).toEqual({ who: 'u7' })
    expect((await tt.as('u8').loans.get()).data).toEqual({ who: 'u8' })
  })
  it('anonymous when no user is given', async () => {
    const tt = testModule(loans)
    expect((await tt.client.loans.get()).status).toBe(401)
  })
})

describe('guards', () => {
  it('testApp rejects an app not made by createApp', () => {
    expect(() => testApp(loans as never)).toThrow(/createApp/)
  })
  let stopped = 0
  afterEach(() => {})
  it('stop() runs plugin stop hooks', async () => {
    const p = definePlugin({ name: 'p', onStop: () => void stopped++ })
    const tt = testApp(createApp().use(p()).use(loans))
    await tt.as('u1').loans.get()
    await tt.stop()
    expect(stopped).toBe(1)
  })
})

describe('testApp().stop() gives the app back as it was', () => {
  it("puts the app's own login back, so a later test file sees the real one", async () => {
    const realAuth = definePlugin({
      name: 'real-auth',
      temenos: '^1',
      provides: Auth,
      setup: ({ provide }) =>
        provide(Auth, {
          async getSession(request: Request) {
            return request.headers.get('authorization') === 'Bearer ok'
              ? { user: { id: 'm1' } }
              : null
          },
        } as never),
    })()
    const app = createApp({ logger: { level: 'silent' } })
      .use(realAuth)
      .use(routes('/me').get('/', ({ user }) => ({ id: user.id })))
    const t = testApp(app)
    expect((await t.request('/me', { user: 'u9' })).status).toBe(200)
    await t.stop()
    const real = await app.handle(
      new Request('http://localhost/me', { headers: { authorization: 'Bearer ok' } }),
    )
    expect(real.status).toBe(200)
    expect(await real.json()).toEqual({ id: 'm1' })
  })
})
