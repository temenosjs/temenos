import { beforeAll, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { auth } from './auth/auth'
import { app, other } from './better-auth'

beforeAll(async () => {
  await (await auth.$context).runMigrations()
})

// #region test
it('shows members their own loans', async () => {
  const t = testApp(app)
  expect((await t.client.loans.get()).status).toBe(401) // nobody signed in
  const mine = await t.as('asha').loans.get() // as this member, with no password
  expect(mine.data?.[0]?.memberId).toBe('asha')
  expect((await t.as('asha').loans.all.get()).status).toBe(403)
  await t.stop()
})
// #endregion test

it('signs up and in over HTTP, as the page shows', async () => {
  const send = (path: string, init: RequestInit = {}) =>
    app.handle(new Request(`http://localhost:3000${path}`, init))
  const json = { 'content-type': 'application/json', origin: 'http://localhost:3000' }
  const person = { email: 'asha@example.com', password: 'a-long-password', name: 'Asha' }
  const up = await send('/api/auth/sign-up/email', {
    method: 'POST',
    headers: json,
    body: JSON.stringify(person),
  })
  expect(up.status).toBe(200)
  const cookie = up.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ')
  expect((await send('/loans', { headers: { cookie } })).status).toBe(200)
  expect((await send('/loans/all', { headers: { cookie } })).status).toBe(403)
  expect((await send('/loans')).status).toBe(401)
  expect(other.routes.length).toBeGreaterThan(0)
})
