import { describe, expect, it } from 'bun:test'
import {
  Auth,
  type AuthProvider,
  createApp,
  currentTenant,
  currentUser,
  definePlugin,
  routes,
  tenantFromPath,
} from '../src'

// ADR-131: an app may install several Auth providers. A browser signs in with a cookie, a script
// with a key; the first provider that claims a request answers, the others are asked in order.

const quiet = { logger: { level: 'silent' } } as const

const authPlugin = (name: string, provider: AuthProvider) =>
  definePlugin({ name, provides: Auth, setup: ({ provide }) => provide(Auth, provider) })()

const asked: string[] = []

/** Signs in from a `session=<id>` cookie, like Better Auth or OAuth. */
const cookieAuth = (roles?: (user: never) => readonly string[]) =>
  authPlugin('cookie-auth', {
    getSession(request) {
      asked.push('cookie')
      const id = /session=([\w-]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
      return id ? { user: { id, role: 'member' } as never } : null
    },
    cookieBased: true,
    ...(roles && { roles }),
  })

/** Signs in from `X-Key: key_<id>[@tenant]`, and claims every request that sends one. */
const keyAuth = () =>
  authPlugin('key-auth', {
    claims: (request) => request.headers.has('x-key'),
    getSession(request) {
      asked.push('key')
      const match = /^key_([\w-]+)(?:@([\w-]+))?$/.exec(request.headers.get('x-key') ?? '')
      if (!match) return null
      return { user: { id: match[1], role: 'robot' } as never, tenant: match[2] ?? null }
    },
  })

/** A provider without `claims` that never finds anybody. */
const nobody = () => authPlugin('nobody', { getSession: () => (asked.push('nobody'), null) })

const memberRoutes = routes('/m')
  .get('/me', ({ user }) => ({ id: user.id, tenant: currentTenant() }))
  .get('/robots', () => ({ ok: true }), { role: 'robot' as never })
  .post('/note', () => ({ ok: true }))
  .get('/who', () => ({ who: currentUser()?.id ?? null }), { public: true })

const call = (
  app: { handle: (r: Request) => Promise<Response> },
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
) => app.handle(new Request(`http://localhost${path}`, { method, headers }))

describe('several Auth providers', () => {
  const app = createApp(quiet).use(cookieAuth()).use(keyAuth()).use(memberRoutes)

  it('a cookie and a key each log in, through the same routes', async () => {
    expect(await (await call(app, '/m/me', { cookie: 'session=ann' })).json()).toEqual({
      id: 'ann',
      tenant: null,
    })
    expect(await (await call(app, '/m/me', { 'x-key': 'key_bot' })).json()).toEqual({
      id: 'bot',
      tenant: null,
    })
    expect((await call(app, '/m/me')).status).toBe(401)
    expect(await (await call(app, '/m/who', { 'x-key': 'key_bot' })).json()).toEqual({
      who: 'bot',
    })
  })

  it('the provider that claims a request answers alone: a bad key is not passed on', async () => {
    asked.length = 0
    const res = await call(app, '/m/me', { 'x-key': 'nonsense', cookie: 'session=ann' })
    expect(res.status).toBe(401)
    expect(asked).toEqual(['key'])
    // a key and a cookie: the key decides
    expect(
      await (await call(app, '/m/me', { 'x-key': 'key_bot', cookie: 'session=ann' })).json(),
    ).toMatchObject({ id: 'bot' })
  })

  it('providers without claims are asked in the order they were added, the first session wins', async () => {
    const ordered = createApp(quiet).use(nobody()).use(cookieAuth()).use(memberRoutes)
    asked.length = 0
    expect((await call(ordered, '/m/me', { cookie: 'session=ann' })).status).toBe(200)
    expect(asked).toEqual(['nobody', 'cookie'])
  })

  it('roles and role routes work the same for each provider', async () => {
    expect((await call(app, '/m/robots', { 'x-key': 'key_bot' })).status).toBe(200)
    expect((await call(app, '/m/robots', { cookie: 'session=ann' })).status).toBe(403)
    // roles() is asked of the provider that found the user, never of another
    const withRoles = createApp(quiet)
      .use(cookieAuth(() => ['robot']))
      .use(keyAuth())
      .use(memberRoutes)
    expect((await call(withRoles, '/m/robots', { cookie: 'session=ann' })).status).toBe(200)
    expect((await call(withRoles, '/m/robots', { 'x-key': 'key_bot' })).status).toBe(200)
  })

  it('CSRF guards the cookie login, not a request a key answers', async () => {
    const crossSite = { origin: 'https://evil.example', cookie: 'session=ann' }
    const blocked = await call(app, '/m/note', crossSite, 'POST')
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { code: string }).code).toBe('CSRF_REJECTED')
    const keyed = await call(app, '/m/note', { ...crossSite, 'x-key': 'key_bot' }, 'POST')
    expect(keyed.status).toBe(201)
  })
})

describe("a credential's tenant", () => {
  const app = createApp({ ...quiet, tenant: tenantFromPath('/w') })
    .use(cookieAuth())
    .use(keyAuth())
    .use(memberRoutes)
    .use(routes('/w/:ws').get('/me', ({ user }) => ({ id: user.id, tenant: currentTenant() })))

  it('is the tenant of a request whose path names none', async () => {
    expect(await (await call(app, '/m/me', { 'x-key': 'key_bot@acme' })).json()).toEqual({
      id: 'bot',
      tenant: 'acme',
    })
  })

  it('may act in its own tenant, and gets 403 TENANT_MISMATCH in another', async () => {
    const own = await call(app, '/w/acme/me', { 'x-key': 'key_bot@acme' })
    expect(await own.json()).toEqual({ id: 'bot', tenant: 'acme' })
    const other = await call(app, '/w/globex/me', { 'x-key': 'key_bot@acme' })
    expect(other.status).toBe(403)
    expect(((await other.json()) as { code: string }).code).toBe('TENANT_MISMATCH')
  })

  it('a credential without a tenant leaves the path to decide', async () => {
    const res = await call(app, '/w/globex/me', { cookie: 'session=ann' })
    expect(await res.json()).toEqual({ id: 'ann', tenant: 'globex' })
  })
})
