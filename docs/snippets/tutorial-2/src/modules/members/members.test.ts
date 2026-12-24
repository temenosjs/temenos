import { afterEach, expect, test } from 'bun:test'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

const { app } = await import('../../app')
// the page shows plain `it`; here the tests need a Postgres
const it = test.skipIf(!reachable)

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

// The real token, end to end, through app.handle() with a Bearer header. It runs first: testApp()
// swaps the app's login for t.as(). It is not rolled back: the setup recreates the tables.
it('the token from /auth/login is accepted by the other routes', async () => {
  const post = (path: string, body: unknown, token?: string) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token && { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
      }),
    )
  const ravi = { email: 'ravi@example.com', password: 'another long passphrase' }
  expect((await post('/auth/register', ravi)).status).toBe(201)
  const { token } = (await (await post('/auth/login', ravi)).json()) as { token: string }

  expect((await post('/books/999/borrow', {})).status).toBe(401)
  // logged in: the request gets past the login check and reaches the rule
  expect((await post('/books/999/borrow', {}, token)).status).toBe(404)
  // a member is not an admin
  expect((await post('/books', { title: 'Emma', author: 'Jane Austen' }, token)).status).toBe(403)
})

// #region test
// src/modules/members/members.test.ts
const asha = { email: 'asha@example.com', password: 'a long passphrase' }

it('a member signs up once and logs in with the right password', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()

  expect((await t.client.auth.register.post(asha)).status).toBe(201)
  const twice = await t.client.auth.register.post(asha)
  expect(twice.error?.value).toMatchObject({ code: 'DUPLICATE' })

  const login = await t.client.auth.login.post(asha)
  expect(login.data?.token).toBeString()

  const wrong = await t.client.auth.login.post({ ...asha, password: 'not the passphrase' })
  expect(wrong.status).toBe(401)
  expect(wrong.error?.value).toMatchObject({ code: 'INVALID_LOGIN' })
})
// #endregion test
