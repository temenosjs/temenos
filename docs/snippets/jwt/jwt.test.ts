import { expect, it } from 'bun:test'
import { app } from './jwt'

it('the jwt guide behaves as written', async () => {
  const login = await app.handle(
    new Request('http://localhost/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'u-1' }),
    }),
  )
  expect(login.status).toBe(201)
  const { token } = (await login.json()) as { token: string }

  const me = await app.handle(
    new Request('http://localhost/members/me', {
      headers: { authorization: `Bearer ${token}` },
    }),
  )
  expect(await me.json()).toEqual({ id: 'u-1' })

  // the token says role: member, so an admin route is 403
  const admin = await app.handle(
    new Request('http://localhost/members/admin', {
      headers: { authorization: `Bearer ${token}` },
    }),
  )
  expect(admin.status).toBe(403)

  // no token at all
  expect((await app.handle(new Request('http://localhost/members/me'))).status).toBe(401)
})
