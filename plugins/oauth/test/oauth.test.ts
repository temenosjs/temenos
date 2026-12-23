import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { createApp, currentUser, definePlugin, type LogRecord, routes } from 'temenos'
import { github, google, oauth } from '../src'

/** A stand-in for the providers, written from their documentation (no real Google or GitHub). */
let provider: ReturnType<typeof Bun.serve>
const tokenRequests: URLSearchParams[] = []
let challenge: string | null = null

beforeAll(() => {
  process.env.SESSION_SECRET = 'a-session-secret-that-is-long-enough-0123'
  provider = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      const bearer = request.headers.get('authorization')
      if (url.pathname === '/token') {
        const body = new URLSearchParams(await request.text())
        tokenRequests.push(body)
        const code = body.get('code')
        if (code === 'bad-200') return Response.json({ error: 'bad_verification_code' })
        if (code === 'bad-400')
          return Response.json(
            { error: 'invalid_grant', error_description: 'Bad Request' },
            { status: 400 },
          )
        if (body.get('code_verifier') && challenge) {
          const hashed = createHash('sha256')
            .update(body.get('code_verifier') as string)
            .digest('base64url')
          if (hashed !== challenge) return Response.json({ error: 'pkce' }, { status: 400 })
        }
        return Response.json({ access_token: `token-${code}`, token_type: 'bearer' })
      }
      if (bearer !== 'Bearer token-good') return new Response('no', { status: 401 })
      if (url.pathname === '/google/userinfo') {
        return Response.json({
          sub: 'g-1',
          email: 'ada@example.com',
          email_verified: true,
          name: 'Ada',
          picture: 'http://x/a.png',
        })
      }
      if (url.pathname === '/github/user') {
        return Response.json({
          id: 42,
          login: 'ada',
          name: null,
          email: null,
          avatar_url: 'http://x/b.png',
        })
      }
      if (url.pathname === '/github/emails') {
        return Response.json([
          { email: 'old@example.com', primary: false, verified: true },
          { email: 'ada@example.com', primary: true, verified: true },
        ])
      }
      return new Response('?', { status: 404 })
    },
  })
})
afterAll(() => provider.stop(true))

const at = (path: string) => `http://localhost:${provider.port}${path}`
const logins: string[] = []

const build = (
  extra: { onLogin?: (p: never) => unknown; baseUrl?: string; log?: LogRecord[] } = {},
) =>
  createApp({ logger: { level: extra.log ? 'warn' : 'silent' } })
    .use(
      definePlugin({
        name: 'read-log',
        setup: ({ onLog }) => onLog((record) => void extra.log?.push(record)),
      })(),
    )
    .use(
      oauth({
        providers: [
          google({
            clientId: 'gid',
            clientSecret: 'gsecret',
            endpoints: {
              authorize: at('/authorize'),
              token: at('/token'),
              userinfo: at('/google/userinfo'),
            },
          }),
          github({
            clientId: 'hid',
            clientSecret: 'hsecret',
            endpoints: {
              authorize: at('/authorize'),
              token: at('/token'),
              userinfo: at('/github/user'),
              emails: at('/github/emails'),
            },
          }),
        ],
        onLogin: (extra.onLogin ??
          ((profile: { provider: string; id: string; email?: string }) => {
            logins.push(`${profile.provider}:${profile.id}:${profile.email}`)
            return { id: `m-${profile.id}`, role: 'member' }
          })) as never,
        ...(extra.baseUrl && { baseUrl: extra.baseUrl }),
      }),
    )
    .use(
      routes('/members')
        .get('/me', ({ user }) => ({ id: user.id, role: (user as { role?: string }).role }))
        .get('/admin', () => ({ ok: true }), { role: 'admin' as never })
        .post('/note', () => ({ ok: true }))
        .get('/who', () => ({ who: currentUser()?.id ?? null }), { public: true }),
    )

const cookies = (response: Response) =>
  Object.fromEntries(
    response.headers
      .getSetCookie()
      .map((c) => c.split(';')[0] as string)
      .map((c) => [c.split('=')[0], c.slice(c.indexOf('=') + 1)]),
  )
const jar = (c: Record<string, string>) =>
  Object.entries(c)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')

/** Runs the login and the callback the way a browser does. */
async function signIn(app: ReturnType<typeof build>, name: string, code = 'good', query = '') {
  const login = await app.handle(new Request(`http://localhost/auth/${name}/login${query}`))
  const target = new URL(login.headers.get('location') as string)
  challenge = target.searchParams.get('code_challenge')
  const flow = cookies(login)
  const callback = await app.handle(
    new Request(
      `http://localhost/auth/${name}/callback?code=${code}&state=${target.searchParams.get('state')}`,
      { headers: { cookie: jar(flow) } },
    ),
  )
  return { login, target, callback }
}

describe('@temenosjs/oauth against stand-ins for Google and GitHub', () => {
  it('the login link goes to the provider with state, scopes and the callback address', async () => {
    const { login, target } = await signIn(build(), 'google')
    expect(login.status).toBe(302)
    expect(target.origin + target.pathname).toBe(at('/authorize'))
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      client_id: 'gid',
      redirect_uri: 'http://localhost/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
    })
    expect(target.searchParams.get('state')?.length).toBeGreaterThan(20)
    expect(target.searchParams.has('code_challenge')).toBe(false) // Google documents no PKCE
    const flow = login.headers.getSetCookie()[0] as string
    expect(flow).toContain('HttpOnly')
    expect(flow).toContain('SameSite=Lax')
  })

  it('Google: the person is signed in, and the session cookie makes them the user', async () => {
    logins.length = 0
    const app = build()
    const { callback } = await signIn(app, 'google')
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toBe('/')
    expect(logins).toEqual(['google:g-1:ada@example.com'])
    const session = cookies(callback).temenos_session as string
    const me = await app.handle(
      new Request('http://localhost/members/me', {
        headers: { cookie: `temenos_session=${session}` },
      }),
    )
    expect(await me.json()).toEqual({ id: 'm-g-1', role: 'member' })
    const who = await app.handle(
      new Request('http://localhost/members/who', {
        headers: { cookie: `temenos_session=${session}` },
      }),
    )
    expect(await who.json()).toEqual({ who: 'm-g-1' })
  })

  it('GitHub: PKCE is used, and the email comes from the primary verified address', async () => {
    logins.length = 0
    tokenRequests.length = 0
    const app = build()
    const { target, callback } = await signIn(app, 'github')
    expect(target.searchParams.get('code_challenge_method')).toBe('S256')
    expect(target.searchParams.get('scope')).toBe('read:user user:email')
    expect(callback.status).toBe(302)
    expect(logins).toEqual(['github:42:ada@example.com'])
    expect(tokenRequests[0]?.get('code_verifier')).toBeTruthy()
    expect(tokenRequests[0]?.get('client_secret')).toBe('hsecret')
  })

  it('no session is 401, an invalid or forged cookie is nobody, and a role route needs the role', async () => {
    const app = build()
    expect((await app.handle(new Request('http://localhost/members/me'))).status).toBe(401)
    const forged = await app.handle(
      new Request('http://localhost/members/me', {
        headers: {
          cookie: 'temenos_session=eyJ1c2VyIjp7ImlkIjoieCJ9LCJleHAiOjk5OTk5OTk5OTk5OTl9.AAAA',
        },
      }),
    )
    expect(forged.status).toBe(401)
    const { callback } = await signIn(app, 'google')
    const cookie = `temenos_session=${cookies(callback).temenos_session}`
    expect(
      (await app.handle(new Request('http://localhost/members/admin', { headers: { cookie } })))
        .status,
    ).toBe(403)
  })

  it('refuses a callback with the wrong state, no flow cookie, or another provider', async () => {
    const app = build()
    const login = await app.handle(new Request('http://localhost/auth/google/login'))
    const flow = jar(cookies(login))
    const wrong = await app.handle(
      new Request('http://localhost/auth/google/callback?code=good&state=nope', {
        headers: { cookie: flow },
      }),
    )
    expect(wrong.status).toBe(400)
    expect(((await wrong.json()) as { code: string }).code).toBe('OAUTH_STATE_INVALID')
    const state = new URL(login.headers.get('location') as string).searchParams.get('state')
    const noCookie = await app.handle(
      new Request(`http://localhost/auth/google/callback?code=good&state=${state}`),
    )
    expect(noCookie.status).toBe(400)
    const other = await app.handle(
      new Request(`http://localhost/auth/github/callback?code=good&state=${state}`, {
        headers: { cookie: flow },
      }),
    )
    expect(other.status).toBe(400)
  })

  it('a bad code (a 400, or a 200 with an error field) is 401, and the person is not signed in', async () => {
    for (const code of ['bad-200', 'bad-400']) {
      const { callback } = await signIn(build(), 'github', code)
      expect(callback.status).toBe(401)
      expect(((await callback.json()) as { code: string }).code).toBe('OAUTH_EXCHANGE_FAILED')
      expect(callback.headers.getSetCookie().some((c) => c.startsWith('temenos_session='))).toBe(
        false,
      )
    }
  })

  it('the provider denying access (?error=) is 401 OAUTH_DENIED', async () => {
    const app = build()
    const login = await app.handle(new Request('http://localhost/auth/google/login'))
    const res = await app.handle(
      new Request('http://localhost/auth/google/callback?error=access_denied', {
        headers: { cookie: jar(cookies(login)) },
      }),
    )
    expect(res.status).toBe(401)
    expect(((await res.json()) as { code: string }).code).toBe('OAUTH_DENIED')
  })

  it('logs why a sign-in failed, for the operator only', async () => {
    const log: LogRecord[] = []
    const { callback } = await signIn(build({ log }), 'google', 'bad-400')
    expect(await callback.text()).not.toContain('invalid_grant')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({
      level: 'warn',
      msg: 'oauth: signing in with google failed',
      provider: 'google',
      reason: 'token exchange answered 400: invalid_grant: Bad Request',
    })
    expect(JSON.stringify(log)).not.toContain('gsecret')
  })

  it('logs a refusal that is a settings mistake, not a cancel or a made-up address', async () => {
    const log: LogRecord[] = []
    const app = build({ log })
    const login = await app.handle(new Request('http://localhost/auth/google/login'))
    const state = new URL(login.headers.get('location') as string).searchParams.get('state')
    const back = (query: string) =>
      app.handle(
        new Request(`http://localhost/auth/google/callback?${query}`, {
          headers: { cookie: jar(cookies(login)) },
        }),
      )
    await back(`error=access_denied&state=${state}`)
    await back('error=invalid_scope&state=made-up')
    expect(log).toEqual([])
    const refused = await back(`error=invalid_scope&error_description=Unknown+scope&state=${state}`)
    expect(refused.status).toBe(401)
    expect(log[0]).toMatchObject({
      msg: 'oauth: google refused the sign-in',
      reason: 'invalid_scope: Unknown scope',
    })
  })

  it('onLogin returning null refuses the person with 403 and no session', async () => {
    const { callback } = await signIn(build({ onLogin: () => null }), 'google')
    expect(callback.status).toBe(403)
    expect(callback.headers.getSetCookie().some((c) => c.startsWith('temenos_session='))).toBe(
      false,
    )
  })

  it('redirect goes back to a local page only', async () => {
    const ok = await signIn(build(), 'google', 'good', '?redirect=/loans/7')
    expect(ok.callback.headers.get('location')).toBe('/loans/7')
    // a browser drops tabs and newlines and reads \ as /: each of these lands on evil.example
    for (const bad of [
      '//evil.example',
      'https://evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      '/\r/evil.example',
      '/ /evil.example',
      '/x/..\\..\\/evil.example',
    ]) {
      const r = await signIn(build(), 'google', 'good', `?redirect=${encodeURIComponent(bad)}`)
      expect(r.callback.headers.get('location')).toBe('/')
    }
  })

  it('logout clears the cookie; the CSRF check applies to it (a cookie session)', async () => {
    const app = build()
    const { callback } = await signIn(app, 'google')
    const cookie = `temenos_session=${cookies(callback).temenos_session}`
    const out = await app.handle(
      new Request('http://localhost/auth/logout', {
        method: 'POST',
        headers: { cookie, origin: 'http://localhost', host: 'localhost' },
      }),
    )
    expect(out.status).toBe(204)
    expect(out.headers.getSetCookie()[0]).toContain('Max-Age=0')
    const cross = await app.handle(
      new Request('http://localhost/members/note', {
        method: 'POST',
        headers: { cookie, origin: 'https://evil.example', host: 'localhost' },
      }),
    )
    expect(cross.status).toBe(403)
  })

  it('an expired session is nobody', async () => {
    const app = build()
    const { callback } = await signIn(app, 'google')
    const session = cookies(callback).temenos_session as string
    const real = Date.now
    Date.now = () => real() + 8 * 24 * 3600 * 1000
    try {
      const res = await app.handle(
        new Request('http://localhost/members/me', {
          headers: { cookie: `temenos_session=${session}` },
        }),
      )
      expect(res.status).toBe(401)
    } finally {
      Date.now = real
    }
  })

  it('Secure cookies on an https base URL; unknown provider is 404', async () => {
    const app = build({ baseUrl: 'https://library.example.com' })
    const login = await app.handle(new Request('http://localhost/auth/google/login'))
    expect(login.headers.getSetCookie()[0]).toContain('Secure')
    expect(new URL(login.headers.get('location') as string).searchParams.get('redirect_uri')).toBe(
      'https://library.example.com/auth/google/callback',
    )
    expect((await app.handle(new Request('http://localhost/auth/gitlab/login'))).status).toBe(404)
  })

  it('refuses to start without credentials', async () => {
    const app = createApp({ logger: { level: 'silent' } }).use(
      oauth({ providers: [github()], onLogin: () => null }),
    )
    const res = await app.handle(new Request('http://localhost/members/me'))
    expect(res.status).toBe(500)
  })
})
