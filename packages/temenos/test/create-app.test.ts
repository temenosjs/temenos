import { describe, expect, it } from 'bun:test'
import { Elysia, t } from 'elysia'
import { getAppConfig } from '../src/app/config'
import { createApp } from '../src/app/create-app'
import { currentUser, requireContext, setUser } from '../src/context'
import { TemenosConfigError } from '../src/errors/config-error'

const get = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  headers: Record<string, string> = {},
) => app.handle(new Request(`http://localhost${path}`, { headers }))

describe('createApp()', () => {
  it('returns an Elysia app that serves requests with a request context', async () => {
    const app = createApp().get('/ping', () => ({ requestId: requireContext('ping').requestId }))
    const r = await get(app, '/ping', { 'x-request-id': 'trace-1' })
    expect(r.status).toBe(200)
    expect(r.headers.get('x-request-id')).toBe('trace-1')
    expect(await r.json()).toEqual({ requestId: 'trace-1' })
  })

  it('is a normal Elysia instance: modules mount with .use()', async () => {
    const members = new Elysia({ prefix: '/members' }).get('/', () => [{ id: 1 }])
    const loans = new Elysia({ prefix: '/loans' }).get('/', () => [{ id: 2 }])
    const app = createApp().use(members).use(loans)
    expect(await (await get(app, '/members')).json()).toEqual([{ id: 1 }])
    expect(await (await get(app, '/loans')).json()).toEqual([{ id: 2 }])
  })

  it('lets a module read the context set by an auth-like hook, with no request parameter', async () => {
    const service = { who: () => currentUser()?.id ?? 'guest' }
    const loans = new Elysia({ prefix: '/loans' })
      .onBeforeHandle(({ headers }) => {
        if (headers['x-user']) setUser({ id: headers['x-user'] })
      })
      .get('/who', () => service.who())
    const app = createApp().use(loans)
    expect(await (await get(app, '/loans/who', { 'x-user': 'member-3' })).text()).toBe('member-3')
    expect(await (await get(app, '/loans/who')).text()).toBe('guest')
  })

  it('answers invalid bodies with 400 VALIDATION_FAILED', async () => {
    const app = createApp().post('/loans', ({ body }) => body, {
      body: t.Object({ bookId: t.String() }),
    })
    const bad = await app.handle(
      new Request('http://localhost/loans', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bookId: 1 }),
      }),
    )
    expect(bad.status).toBe(400)
  })
})

describe('createApp() options', () => {
  it('defaults: timezone UTC, no docs settings', () => {
    const config = getAppConfig(createApp())
    expect(config.timezone).toBe('UTC')
    expect(config.docs).toEqual({ path: '/docs', enabled: true })
  })

  it('stores the timezone and docs settings per app', () => {
    const a = createApp({
      timezone: 'Asia/Kolkata',
      docs: { title: 'Library API', version: '1.2.0', path: '/reference', enabled: false },
    })
    const b = createApp({ timezone: 'Europe/Paris' })
    expect(getAppConfig(a).timezone).toBe('Asia/Kolkata')
    expect(getAppConfig(a).docs).toEqual({
      title: 'Library API',
      version: '1.2.0',
      path: '/reference',
      enabled: false,
    })
    expect(getAppConfig(b).timezone).toBe('Europe/Paris')
  })

  it('refuses an unknown timezone and says what to use', () => {
    let error: unknown
    try {
      createApp({ timezone: 'Mars/Olympus' })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(TemenosConfigError)
    expect((error as Error).message).toContain('Mars/Olympus')
    expect((error as Error).message).toContain('Asia/Kolkata')
  })

  it('refuses a docs path that does not start with / or ends with /', () => {
    expect(() => createApp({ docs: { path: 'docs' } })).toThrow(TemenosConfigError)
    expect(() => createApp({ docs: { path: '/docs/' } })).toThrow(TemenosConfigError)
  })

  it('the config stays attached after modules are mounted with .use()', () => {
    const app = createApp({ timezone: 'Asia/Kolkata' }).use(
      new Elysia({ prefix: '/x' }).get('/', () => 1),
    )
    expect(getAppConfig(app).timezone).toBe('Asia/Kolkata')
  })

  it('getAppConfig() falls back to the defaults for an app not made by createApp()', () => {
    expect(getAppConfig(new Elysia()).timezone).toBe('UTC')
  })
})
