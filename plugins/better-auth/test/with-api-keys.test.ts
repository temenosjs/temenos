import { beforeAll, describe, expect, it } from 'bun:test'
import { apiKeys, currentApiKey, generateApiKey } from '@temenosjs/api-keys'
import { createApp, currentTenant, routes, tenantFromPath } from 'temenos'
import { betterAuth } from '../src'
import { auth, migrate } from './fixtures/library'

// ADR-131: people sign in through Better Auth in the browser, scripts call with API keys, and the
// same routes, roles and guards serve both.

const keys = new Map<string, { user: { id: string; role: string }; tenant: string }>()
const robot = generateApiKey('sk_live')
keys.set(robot.hash, { user: { id: 'robot-1', role: 'admin' }, tenant: 'acme' })

const app = createApp({ logger: { level: 'silent' }, tenant: tenantFromPath('/v1/workspaces') })
  .use(betterAuth(auth))
  .use(apiKeys({ find: (hash) => keys.get(hash), prefix: ['sk_live', 'sk_test'] }))
  .use(
    routes('/v1/workspaces/:ws')
      .get('/me', ({ user }) => ({
        id: user.id,
        key: currentApiKey()?.prefix ?? null,
        tenant: currentTenant(),
      }))
      .get('/admin', () => ({ ok: true }), { role: 'admin' as never })
      .post('/notes', () => ({ ok: true })),
  )

const call = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.handle(new Request(`http://localhost${path}`, { method, headers }))

describe('Better Auth and API keys in one app', () => {
  let cookie = ''
  beforeAll(async () => {
    await migrate()
    const res = await app.handle(
      new Request('http://localhost/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'kai@example.com', password: 'password1234', name: 'Kai' }),
      }),
    )
    expect(res.status).toBe(200)
    cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  })

  it('a browser session and an API key both log in', async () => {
    const browser = await call('/v1/workspaces/acme/me', { cookie })
    expect(browser.status).toBe(200)
    expect(await browser.json()).toMatchObject({ key: null, tenant: 'acme' })
    const script = await call('/v1/workspaces/acme/me', {
      authorization: `Bearer ${robot.key}`,
    })
    expect(await script.json()).toEqual({ id: 'robot-1', key: 'sk_live', tenant: 'acme' })
    expect((await call('/v1/workspaces/acme/me')).status).toBe(401)
  })

  it('role routes see each user the same way', async () => {
    expect((await call('/v1/workspaces/acme/admin', { 'x-api-key': robot.key })).status).toBe(200)
    expect((await call('/v1/workspaces/acme/admin', { cookie })).status).toBe(403)
  })

  it('a key cannot act in another workspace, and a bad key does not fall back to the cookie', async () => {
    const other = await call('/v1/workspaces/globex/me', { 'x-api-key': robot.key })
    expect(other.status).toBe(403)
    const bad = await call('/v1/workspaces/acme/me', { 'x-api-key': 'sk_live_nope', cookie })
    expect(bad.status).toBe(401)
  })

  it('CSRF still guards the cookie, but not a key', async () => {
    const crossSite = { origin: 'https://evil.example', cookie }
    expect((await call('/v1/workspaces/acme/notes', crossSite, 'POST')).status).toBe(403)
    const keyed = { ...crossSite, 'x-api-key': robot.key }
    expect((await call('/v1/workspaces/acme/notes', keyed, 'POST')).status).toBe(201)
  })
})
