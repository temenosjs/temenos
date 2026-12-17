// Fixes from building a real app on Temenos: a stopped app starts again, guards that run before
// validation, organizations as tenants, the app's own login in tests, and a test app on a real port.
import { describe, expect, it } from 'bun:test'
import {
  Auth,
  createApp,
  cron,
  definePlugin,
  NotFoundException,
  requireMembership,
  routes,
  t,
  tenantFromPath,
} from '../src'
import { testApp } from '../src/testing'

const silent = { logger: { level: 'silent' as const } }

describe('a stopped app starts again', () => {
  it('listen() after testApp().stop() starts the plugins again and answers /ready', async () => {
    let open = false
    let starts = 0
    const thing = definePlugin({
      name: 'thing',
      temenos: '^1',
      onStart: () => {
        open = true
        starts++
      },
      onStop: () => {
        open = false
      },
    })
    const app = createApp(silent)
      .use(thing())
      .use(cron('tick', '0 0 * * *', () => {}))
      .use(routes('/state').get('/', () => ({ open }), { public: true }))
    const tt = testApp(app)
    expect(await (await tt.request('/state')).json()).toEqual({ open: true })
    await tt.stop()
    expect(open).toBe(false)

    app.listen(0)
    try {
      const base = `http://localhost:${app.server?.port}`
      expect(await (await fetch(`${base}/state`)).json()).toEqual({ open: true })
      expect((await fetch(`${base}/ready`)).status).toBe(200)
      expect(starts).toBe(2)
    } finally {
      await app.stop()
    }
    expect(open).toBe(false)
  })

  it('a second testApp() of the same app gets started plugins', async () => {
    let open = false
    const thing = definePlugin({
      name: 'thing2',
      temenos: '^1',
      onStart: () => {
        open = true
      },
      onStop: () => {
        open = false
      },
    })
    const app = createApp(silent)
      .use(thing())
      .use(routes('/state').get('/', () => ({ open }), { public: true }))
    const first = testApp(app)
    await first.request('/state')
    await first.stop()
    const second = testApp(app)
    expect(await (await second.request('/state')).json()).toEqual({ open: true })
    await second.stop()
  })
})

describe('guard: checks before validation', () => {
  const onlyBook7 = ({ params }: { params: Readonly<Record<string, string | undefined>> }) => {
    if (params.id !== '7') throw new NotFoundException()
  }
  const app = createApp(silent).use(
    routes('/books')
      .patch('/:id', ({ body }) => body, {
        params: t.Object({ id: t.Numeric() }),
        body: t.Object({ title: t.String({ minLength: 1 }) }),
        guard: onlyBook7,
      })
      .get('/:id', ({ params }) => params, { params: t.Object({ id: t.Numeric() }) }),
  )
  const tt = testApp(app)
  const patch = (id: string, body: unknown) =>
    tt.request(`/books/${id}`, {
      method: 'PATCH',
      user: 'm1',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('refuses with its own answer before the body is validated', async () => {
    expect((await patch('8', { title: '' })).status).toBe(404)
    expect((await patch('7', { title: '' })).status).toBe(400)
    expect((await patch('7', { title: 'Dune' })).status).toBe(200)
  })

  it('a visitor is still refused by the login check first', async () => {
    const res = await tt.request('/books/8', { method: 'PATCH' })
    expect(res.status).toBe(401)
  })
})

describe('organizations as tenants', () => {
  const members: Record<string, string[]> = { acme: ['m1'], zed: ['m2'] }
  const bookRoutes = routes('/orgs/:org/books', {
    guard: requireMembership((user, org) => members[org]?.includes(user.id) ?? false),
  }).post('/', ({ body, params }) => ({ org: params.org, ...body }), {
    body: t.Object({ title: t.String({ minLength: 1 }) }),
  })
  const app = createApp({ ...silent, tenant: tenantFromPath('/orgs') }).use(bookRoutes)
  const tt = testApp(app)
  const post = (org: string, user: string | undefined, body: unknown) =>
    tt.request(`/orgs/${org}/books`, {
      method: 'POST',
      ...(user && { user }),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('a member works in their organization', async () => {
    const res = await post('acme', 'm1', { title: 'Dune' })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ org: 'acme', title: 'Dune' })
  })

  it('a stranger gets 404 even with a body that would not validate', async () => {
    expect((await post('acme', 'm2', {})).status).toBe(404)
    expect((await post('nowhere', 'm2', { title: 'x' })).status).toBe(404)
  })

  it('a visitor gets 401', async () => {
    expect((await post('acme', undefined, { title: 'x' })).status).toBe(401)
  })

  it('tenantFromPath reads the segment after the prefix, and nothing elsewhere', async () => {
    const resolve = tenantFromPath('/orgs/')
    const at = (path: string) => resolve(new Request(`http://localhost${path}`), null)
    expect(await at('/orgs/acme/books')).toBe('acme')
    expect(await at('/orgs/acme')).toBe('acme')
    expect(await at('/orgs/')).toBeNull()
    expect(await at('/orgsx/acme')).toBeNull()
    expect(await at('/books')).toBeNull()
  })
})

describe("testApp(app, { auth: 'real' })", () => {
  const realAuth = definePlugin({
    name: 'cookie-auth',
    temenos: '^1',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        async getSession(request: Request) {
          return request.headers.get('cookie') === 'session=ok' ? { user: { id: 'm1' } } : null
        },
      } as never),
  })
  const app = () =>
    createApp(silent)
      .use(realAuth())
      .use(routes('/me').get('/', ({ user }) => ({ id: user.id })))

  it("keeps the app's own login: a real cookie works", async () => {
    const tt = testApp(app(), { auth: 'real' })
    const res = await tt.request('/me', { headers: { cookie: 'session=ok' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'm1' })
    expect((await tt.request('/me')).status).toBe(401)
    await tt.stop()
  })

  it('refuses the fake login, which would mean nothing there', async () => {
    const tt = testApp(app(), { auth: 'real' })
    expect(() => tt.as('m1')).toThrow(/auth: 'real'/)
    expect(() => tt.request('/me', { user: 'm1' })).toThrow(/auth: 'real'/)
    await tt.stop()
  })
})

describe('testApp().serve()', () => {
  it('serves the test app on a real port until stop()', async () => {
    const tt = testApp(
      createApp(silent).use(routes('/ping').get('/', () => 'pong', { public: true })),
    )
    const { url } = await tt.serve()
    expect(await (await fetch(`${url}/ping`)).text()).toBe('pong')
    await tt.stop()
    expect(
      await fetch(`${url}/ping`).then(
        () => 'open',
        () => 'closed',
      ),
    ).toBe('closed')
  })
})
