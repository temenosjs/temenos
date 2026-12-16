import { Database } from 'bun:sqlite'
import { beforeAll, describe, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { openAPI } from 'better-auth/plugins'
import { createApp } from 'temenos'
import { betterAuth } from '../src'
import { app, auth, memberRoutes, migrate, signUp } from './fixtures/library'

const call = (path: string, cookie?: string) =>
  app.handle(new Request(`http://localhost${path}`, { headers: cookie ? { cookie } : {} }))

describe('@temenosjs/better-auth', () => {
  let cookie = ''
  beforeAll(async () => {
    await migrate()
    cookie = await signUp('ann@example.com')
  })

  it("serves Better Auth's own routes under the prefix", async () => {
    expect(cookie).toContain('better-auth')
    const session = await call('/api/auth/get-session', cookie)
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user: { email: 'ann@example.com' } })
  })

  it("does not rewrite Better Auth's status codes", async () => {
    // Temenos turns a POST into 201 by default; a mounted handler's own Response must survive
    const res = await app.handle(
      new Request('http://localhost/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'raj@example.com', password: 'password1234', name: 'Raj' }),
      }),
    )
    expect(res.status).toBe(200)
  })

  it('a Better Auth session is the logged-in user', async () => {
    const res = await call('/members/me', cookie)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: 'ann@example.com' })
  })

  it('no cookie is 401, and a public route still works', async () => {
    expect((await call('/members/me')).status).toBe(401)
    expect(await (await call('/members/public')).json()).toEqual({ who: null })
    const who = (await (await call('/members/public', cookie)).json()) as { who: string | null }
    expect(typeof who.who).toBe('string')
  })

  it('roles come from the user object, so the admin plugin just works', async () => {
    // Better Auth without its admin plugin puts no role on the user: the route is 403
    expect((await call('/members/admin', cookie)).status).toBe(403)
  })

  it('the session Better Auth reports is the one the contract hands over', async () => {
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
    expect(session).not.toBeNull()
    expect((session as { user: { email: string } }).user.email).toBe('ann@example.com')
  })
})

describe('@temenosjs/better-auth in the API reference', () => {
  // biome-ignore lint/suspicious/noExplicitAny: test reads arbitrary JSON
  const spec = async (a: { handle(r: Request): Response | Promise<Response> }): Promise<any> =>
    (await a.handle(new Request('http://localhost/docs/json'))).json()

  const documented = async (prefix?: string) => {
    const withOpenAPI = createAuth({
      database: new Database(':memory:'),
      emailAndPassword: { enabled: true },
      secret: 'a-very-long-test-secret-value-0123456789',
      baseURL: `http://localhost${prefix ?? ''}`,
      plugins: [openAPI({ disableDefaultReference: true })],
    })
    await (await withOpenAPI.$context).runMigrations()
    return createApp({ logger: { level: 'silent' }, docs: { enabled: true } })
      .use(betterAuth(withOpenAPI, prefix ? { prefix } : {}))
      .use(memberRoutes)
  }

  it("lists Better Auth's routes under the prefix, grouped under Auth", async () => {
    const doc = await spec(await documented())
    expect(doc.paths['/api/auth/*']).toBeUndefined()
    const signIn = doc.paths['/api/auth/sign-in/email'].post
    expect(signIn.tags).toEqual(['Auth'])
    expect(signIn.requestBody.content['application/json'].schema.required).toEqual([
      'email',
      'password',
    ])
    expect(doc.paths['/api/auth/get-session'].get).toBeDefined()
    expect(doc.components.schemas.User).toBeDefined()
    expect(doc.tags.map((t: { name: string }) => t.name)).toContain('Auth')
    // the app's own routes are still there, with the app's security scheme
    expect(doc.paths['/members/me'].get.tags).toEqual(['Members'])
    expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' })
  })

  it('follows a moved prefix', async () => {
    const doc = await spec(await documented('/auth'))
    expect(doc.paths['/auth/sign-up/email'].post).toBeDefined()
    expect(doc.paths['/api/auth/sign-up/email']).toBeUndefined()
  })

  it("without Better Auth's openAPI() plugin, the catch-all route is still hidden", async () => {
    const a = createApp({ logger: { level: 'silent' }, docs: { enabled: true } })
      .use(betterAuth(auth))
      .use(memberRoutes)
    const paths = Object.keys((await spec(a)).paths)
    expect(paths.some((p) => p.startsWith('/api/auth'))).toBe(false)
    expect(paths).toContain('/members/me')
  })
})
