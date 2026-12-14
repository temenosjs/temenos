import { beforeAll, describe, expect, it } from 'bun:test'
import { app, auth, migrate, signUp } from './fixtures/library'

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
