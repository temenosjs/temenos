import './test-env'
import { afterAll, beforeAll, beforeEach, expect, it, spyOn } from 'bun:test'
import { eq } from 'drizzle-orm'
import { runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import { app, db, logins, memberService, members, splitApp, sqlite } from './app'
import { app as gitlabApp } from './gitlab'

/** What Google, GitHub and GitLab answer, by address. */
let answers: Record<string, unknown> = {}
const real = globalThis.fetch
const fake = spyOn(globalThis, 'fetch').mockImplementation((async (
  input: string | URL | Request,
  init?: RequestInit,
) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url in answers) return Response.json(answers[url])
  return real(input as string, init)
}) as typeof fetch)

beforeAll(() => {
  sqlite.run(
    'CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT, email TEXT UNIQUE, role TEXT NOT NULL, suspended INTEGER NOT NULL)',
  )
  sqlite.run(
    'CREATE TABLE logins (provider TEXT NOT NULL, provider_id TEXT NOT NULL, member_id TEXT NOT NULL, PRIMARY KEY (provider, provider_id))',
  )
})
beforeEach(async () => {
  await db.delete(logins)
  await db.delete(members)
  answers = {
    'https://oauth2.googleapis.com/token': { access_token: 'g' },
    'https://openidconnect.googleapis.com/v1/userinfo': {
      sub: '1001',
      email: 'asha@example.com',
      email_verified: true,
      name: 'Asha',
    },
    'https://github.com/login/oauth/access_token': { access_token: 'h' },
    'https://api.github.com/user': { id: 42, login: 'asha' },
    'https://api.github.com/user/emails': [
      { email: 'asha@example.com', primary: true, verified: true },
    ],
    'https://gitlab.com/oauth/token': { access_token: 'l' },
    'https://gitlab.com/oauth/userinfo': {
      sub: '7',
      email: 'ravi@library.example',
      email_verified: true,
    },
  }
})
afterAll(() => {
  fake.mockRestore()
})

type App = { handle(request: Request): Promise<Response> }
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ')

/** The trip a browser makes: login link, the provider, back to the callback. */
async function signIn(target: App, provider: string, query = '') {
  const login = await target.handle(
    new Request(`http://localhost:3000/auth/${provider}/login${query}`),
  )
  expect(login.status).toBe(302)
  const to = new URL(login.headers.get('location') as string)
  const done = await target.handle(
    new Request(
      `http://localhost:3000/auth/${provider}/callback?code=c&state=${to.searchParams.get('state')}`,
      { headers: { cookie: cookiesOf(login) } },
    ),
  )
  return { to, done, cookie: cookiesOf(done) }
}
const get = (target: App, path: string, cookie: string) =>
  target.handle(new Request(`http://localhost:3000${path}`, { headers: { cookie } }))

it('signs in with Google, then GitHub links to the same member by verified email', async () => {
  const first = await signIn(app, 'google')
  expect(first.to.origin).toBe('https://accounts.google.com')
  expect(first.to.searchParams.get('redirect_uri')).toBe(
    'http://localhost:3000/auth/google/callback',
  )
  expect(first.done.headers.get('location')).toBe('/loans')
  const { memberId } = (await (await get(app, '/loans', first.cookie)).json()) as {
    memberId: string
  }

  const second = await signIn(app, 'github', '?redirect=/fines')
  expect(second.done.headers.get('location')).toBe('/fines')
  expect(await (await get(app, '/loans', second.cookie)).json()).toMatchObject({ memberId })
  expect(await db.select().from(members)).toHaveLength(1)
  expect(await db.select().from(logins)).toHaveLength(2)
})

it('an unverified email links to nobody', async () => {
  await signIn(app, 'google')
  answers['https://api.github.com/user/emails'] = [
    { email: 'asha@example.com', primary: true, verified: false },
  ]
  await signIn(app, 'github')
  expect(await db.select().from(members)).toHaveLength(2)
})

it('a suspended member is refused, and errors read as documented', async () => {
  await signIn(app, 'google')
  await db.update(members).set({ suspended: true })
  const refused = await signIn(app, 'google')
  expect(await refused.done.json()).toEqual({
    statusCode: 403,
    error: 'Forbidden',
    message: 'This account may not sign in',
    code: 'OAUTH_REFUSED',
    requestId: expect.any(String),
  })
  const denied = await get(app, '/auth/google/callback?error=access_denied', '')
  expect(await denied.json()).toMatchObject({ statusCode: 401, code: 'OAUTH_DENIED' })
  const stale = await get(app, '/auth/google/callback?code=c&state=s', '')
  expect(await stale.json()).toMatchObject({ statusCode: 400, code: 'OAUTH_STATE_INVALID' })
  answers['https://oauth2.googleapis.com/token'] = { error: 'invalid_client' }
  const failed = await signIn(app, 'google')
  expect(await failed.done.json()).toMatchObject({ statusCode: 401, code: 'OAUTH_EXCHANGE_FAILED' })
})

it('logout clears the cookie, and a post from another site is refused', async () => {
  const { cookie } = await signIn(app, 'google')
  const post = (path: string, origin: string) =>
    app.handle(
      new Request(`http://localhost:3000${path}`, { method: 'POST', headers: { cookie, origin } }),
    )
  expect((await post('/fines', 'http://localhost:3000')).status).toBe(201)
  expect(await (await post('/fines', 'https://evil.example')).json()).toMatchObject({
    code: 'CSRF_REJECTED',
  })
  const out = await post('/auth/logout', 'http://localhost:3000')
  expect(out.status).toBe(204)
  expect(out.headers.get('set-cookie')).toContain('temenos_session=; Path=/; Max-Age=0')
})

it('a frontend on another address, and a role that is read again', async () => {
  const { to, done, cookie } = await signIn(splitApp, 'google')
  expect(to.searchParams.get('redirect_uri')).toBe(
    'https://api.library.example/auth/google/callback',
  )
  expect(done.headers.getSetCookie()[0]).toContain('Secure')
  expect(done.headers.get('location')).toBe('/signed-in')
  const back = await get(splitApp, '/signed-in', cookie)
  expect(back.status).toBe(302)
  expect(back.headers.get('location')).toMatch(/^https:\/\/app\.library\.example\/?$/)
  expect(await (await get(splitApp, '/me', cookie)).json()).toMatchObject({ role: 'member' })

  expect((await get(splitApp, '/staff/members', cookie)).status).toBe(403)
  await db.update(members).set({ role: 'admin' })
  expect((await get(splitApp, '/staff/members', cookie)).status).toBe(200)
  await db.update(members).set({ suspended: true })
  expect((await get(splitApp, '/staff/members', cookie)).status).toBe(403)
})

it('a provider of your own, for one email domain', async () => {
  const { to, cookie } = await signIn(gitlabApp, 'gitlab')
  expect(to.searchParams.get('code_challenge_method')).toBe('S256')
  expect(await (await get(gitlabApp, '/me', cookie)).json()).toEqual({
    id: 'gitlab:7',
    role: 'admin',
  })
  answers['https://gitlab.com/oauth/userinfo'] = {
    sub: '8',
    email: 'x@example.com',
    email_verified: true,
  }
  expect((await signIn(gitlabApp, 'gitlab')).done.status).toBe(403)
})

// #region test
it('links a GitHub account to the member with the same verified email', async () => {
  // the rules of signing in are your service: call it with a profile
  const asha = { email: 'asha@example.com', emailVerified: true, raw: {} }
  const t = testApp(app)
  await runWithContext(t, async () => {
    const first = await memberService.signIn({ provider: 'google', id: '1001', ...asha })
    const second = await memberService.signIn({ provider: 'github', id: '42', ...asha })
    expect(second?.id).toBe(first?.id as string)
  })
  await t.stop()
})

it('shows a member their loans', async () => {
  // everything after signing in: a fake login, no Google and no cookie
  const t = testApp(app)
  const answer = await t.request('/loans', { user: { id: 'm-1', role: 'member' } })
  expect(await answer.json()).toEqual({ memberId: 'm-1', loans: [] })
  await t.stop()
})
// #endregion test

it('keeps the email a member already has', async () => {
  await signIn(app, 'google')
  const [member] = await db.select().from(members).where(eq(members.email, 'asha@example.com'))
  expect(member).toMatchObject({ name: 'Asha', role: 'member', suspended: false })
})
