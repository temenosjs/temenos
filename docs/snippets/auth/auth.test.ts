import { expect, it } from 'bun:test'
import { app } from './auth'

const call = (path: string, token?: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )

it('the auth guide behaves as written', async () => {
  // login required by default
  expect((await call('/members/me')).status).toBe(401)
  expect((await call('/members/me', 'tok-1')).status).toBe(200)
  expect(await (await call('/members/me', 'tok-1')).json()).toEqual({
    id: 'u-1',
    email: 'ann@example.com',
  })

  // the role comes from the user object
  expect((await call('/members/admin', 'tok-1')).status).toBe(403)
  expect((await call('/members/admin', 'tok-2')).status).toBe(200)

  // a public route works logged out, and currentUser() still sees a logged-in user
  expect(await (await call('/members/public')).json()).toEqual({ who: null })
  expect(await (await call('/members/public', 'tok-1')).json()).toEqual({
    who: 'ann@example.com',
  })

  // the provider's own routes are served by its plugin
  const login = await app.handle(
    new Request('http://localhost/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ann@example.com' }),
    }),
  )
  expect(login.status).toBe(201)
})
