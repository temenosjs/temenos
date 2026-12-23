import { beforeAll, expect, it } from 'bun:test'
import { sign } from '@temenosjs/jwt'
import { eq } from 'drizzle-orm'
import { hash } from 'temenos/crypto'
import { testApp } from 'temenos/testing'
import { app, db, members, sqlite, tokens } from './login'

beforeAll(async () => {
  sqlite.run(
    'CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL)',
  )
  sqlite.run(
    'CREATE TABLE refresh_tokens (hash TEXT PRIMARY KEY, family TEXT NOT NULL, member_id TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER)',
  )
  await db.insert(members).values({
    id: 'm-1',
    email: 'asha@example.com',
    passwordHash: await hash('correct horse'),
    role: 'member',
  })
})

type Pair = { accessToken: string; refreshToken: string }
const post = (path: string, body: object) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
const get = (path: string, token?: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )
const login = async () =>
  (await (
    await post('/auth/login', { email: 'asha@example.com', password: 'correct horse' })
  ).json()) as Pair

it('logs in, and the claims are the user', async () => {
  const { accessToken } = await login()
  expect(await (await get('/members/me', accessToken)).json()).toEqual({
    id: 'm-1',
    role: 'member',
  })
  expect((await get('/members', accessToken)).status).toBe(403)

  const none = await get('/members/me')
  expect(none.status).toBe(401)
  expect(await none.json()).toMatchObject({
    statusCode: 401,
    error: 'Unauthorized',
    message: 'Unauthorized',
    code: 'UNAUTHORIZED',
  })
  const wrong = await post('/auth/login', { email: 'asha@example.com', password: 'nope' })
  const unknown = await post('/auth/login', { email: 'who@example.com', password: 'nope' })
  for (const answer of [wrong, unknown]) {
    expect(answer.status).toBe(401)
    expect(await answer.json()).toMatchObject({ code: 'WRONG_LOGIN' })
  }
})

it('a refresh token works once, and picks up a new role', async () => {
  const first = await login()
  await db.update(members).set({ role: 'admin' }).where(eq(members.id, 'm-1'))
  const second = (await (
    await post('/auth/refresh', { refreshToken: first.refreshToken })
  ).json()) as Pair
  expect((await get('/members', second.accessToken)).status).toBe(200)

  // the first one again: someone copied it, so the whole login ends
  const again = await post('/auth/refresh', { refreshToken: first.refreshToken })
  expect(await again.json()).toMatchObject({ statusCode: 401, code: 'SESSION_ENDED' })
  expect((await post('/auth/refresh', { refreshToken: second.refreshToken })).status).toBe(401)
})

it('logout ends the login', async () => {
  const { refreshToken } = await login()
  expect((await post('/auth/logout', { refreshToken })).ok).toBe(true)
  expect((await post('/auth/refresh', { refreshToken })).status).toBe(401)
})

it('a token for another app or without an expiry is refused', async () => {
  const other = await sign({ sub: 'm-1', role: 'admin' }, { ...tokens, audience: 'other-app' })
  expect((await get('/members/me', other)).status).toBe(401)
  expect((await get('/members/me', 'not-a-token')).status).toBe(401)
})

// #region test
it('members cannot list members', async () => {
  // most tests need no token: `as` logs a user in directly
  const t = testApp(app)
  const answer = await t.request('/members', { user: { id: 'm-1', role: 'member' } })
  expect(answer.status).toBe(403)
  await t.stop()
})

it('refuses an expired token', async () => {
  // `auth: 'real'` keeps jwt(), to test the tokens themselves
  const t = testApp(app, { auth: 'real' })
  const expired = await sign({ sub: 'm-1', role: 'member' }, { ...tokens, expiresIn: '-1s' })
  const headers = { authorization: `Bearer ${expired}` }
  expect((await t.request('/members/me', { headers })).status).toBe(401)
  await t.stop()
})
// #endregion test
