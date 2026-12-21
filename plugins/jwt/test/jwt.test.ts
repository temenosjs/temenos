import { describe, expect, it } from 'bun:test'
import { SignJWT } from 'jose'
import { createApp, routes } from 'temenos'
import { jwt, sign } from '../src'
import { app, SECRET } from './fixtures/library'

const call = (path: string, token?: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )

const token = (claims: Record<string, unknown>, secret = SECRET) =>
  sign({ sub: 'u-1', ...claims } as never, { secret })

describe('@temenosjs/jwt', () => {
  it('a signed token logs the user in', async () => {
    const res = await call('/members/me', await token({}))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ id: 'u-1' })
  })

  it('no token is 401, and a public route still works', async () => {
    expect((await call('/members/me')).status).toBe(401)
    expect(await (await call('/members/public')).json()).toEqual({ who: null })
    expect(await (await call('/members/public', await token({}))).json()).toEqual({ who: 'u-1' })
  })

  it('a claim becomes the role, so `role` routes work with no extra wiring', async () => {
    expect((await call('/members/admin', await token({ role: 'member' }))).status).toBe(403)
    expect((await call('/members/admin', await token({ role: 'admin' }))).status).toBe(200)
  })

  describe('a token it will not accept is simply nobody (401), never a 500', () => {
    it('signed with another secret', async () => {
      const forged = await token({}, 'a-different-secret-that-is-long-enough-12345')
      expect((await call('/members/me', forged)).status).toBe(401)
    })

    it('expired', async () => {
      const expired = await new SignJWT({ sub: 'u-1' })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
        .sign(new TextEncoder().encode(SECRET))
      expect((await call('/members/me', expired)).status).toBe(401)
    })

    it('signed with the right secret but another algorithm (HS512)', async () => {
      const other = await new SignJWT({ sub: 'u-1' })
        .setProtectedHeader({ alg: 'HS512' })
        .setExpirationTime('1h')
        .sign(new TextEncoder().encode(SECRET))
      expect((await call('/members/me', other)).status).toBe(401)
    })

    it('a token that never expires (no exp claim)', async () => {
      const forever = await new SignJWT({ sub: 'u-1' })
        .setProtectedHeader({ alg: 'HS256' })
        .sign(new TextEncoder().encode(SECRET))
      expect((await call('/members/me', forever)).status).toBe(401)
    })

    it('a token with no `sub` (a machine token of the same issuer): never a user with id ""', async () => {
      for (const claims of [{}, { sub: '' }, { sub: 42 }]) {
        const anonymous = await new SignJWT(claims as never)
          .setProtectedHeader({ alg: 'HS256' })
          .setExpirationTime('1h')
          .sign(new TextEncoder().encode(SECRET))
        expect((await call('/members/me', anonymous)).status).toBe(401)
      }
    })

    it('not a token at all', async () => {
      expect((await call('/members/me', 'not-a-jwt')).status).toBe(401)
    })

    it('`alg: none`, the classic forgery', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
      const body = Buffer.from(JSON.stringify({ sub: 'u-1', role: 'admin' })).toString('base64url')
      expect((await call('/members/admin', `${header}.${body}.`)).status).toBe(401)
    })
  })

  it('the app can issue its own tokens with sign()', async () => {
    const login = await app.handle(
      new Request('http://localhost/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'u-7', role: 'admin' }),
      }),
    )
    expect(login.status).toBe(201)
    const { token: issued } = (await login.json()) as { token: string }
    expect((await call('/members/admin', issued)).status).toBe(200)
    expect(await (await call('/members/me', issued)).json()).toEqual({ id: 'u-7', role: 'admin' })
  })

  describe('a verified token is remembered briefly, without weakening any check', () => {
    const SECRET_BYTES = new TextEncoder().encode(SECRET)

    it('a remembered token stops working the moment it expires', async () => {
      const now = Math.floor(Date.now() / 1000)
      const shortLived = await new SignJWT({ sub: 'u-1' })
        .setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime(now + 2)
        .sign(SECRET_BYTES)
      expect((await call('/members/me', shortLived)).status).toBe(200)
      expect((await call('/members/me', shortLived)).status).toBe(200)
      await Bun.sleep((now + 2) * 1000 - Date.now() + 50)
      expect((await call('/members/me', shortLived)).status).toBe(401)
    })

    it('a token that failed is checked in full again, never remembered', async () => {
      const forged = await token({}, 'a-different-secret-that-is-long-enough-12345')
      expect((await call('/members/me', forged)).status).toBe(401)
      expect((await call('/members/me', forged)).status).toBe(401)
    })

    it('each request gets its own copy of the claims', async () => {
      const seen: unknown[] = []
      const mutating = createApp({ logger: { level: 'silent' } })
        .use(jwt({ secret: SECRET }))
        .use(
          routes('/x').get('/', ({ user }) => {
            seen.push((user as { role?: unknown }).role)
            ;(user as { role?: unknown }).role = 'admin'
            return 'ok'
          }),
        )
      const t = await token({ role: 'member' })
      const get = () =>
        mutating.handle(
          new Request('http://localhost/x/', { headers: { authorization: `Bearer ${t}` } }),
        )
      await get()
      await get()
      expect(seen).toEqual(['member', 'member'])
    })

    it('a user() that throws is nobody, also for a remembered token', async () => {
      let fail = false
      const flaky = createApp({ logger: { level: 'silent' } })
        .use(
          jwt({
            secret: SECRET,
            user: (claims) => {
              if (fail) throw new Error('no')
              return { id: String(claims.sub) }
            },
          }),
        )
        .use(routes('/x').get('/', ({ user }) => user.id))
      const t = await token({})
      const get = () =>
        flaky.handle(
          new Request('http://localhost/x/', { headers: { authorization: `Bearer ${t}` } }),
        )
      expect((await get()).status).toBe(200)
      fail = true
      expect((await get()).status).toBe(401)
    })
  })

  describe('options', () => {
    it('issuer and audience are checked', async () => {
      const strict = createApp({ logger: { level: 'silent' } })
        .use(jwt({ secret: SECRET, issuer: 'library', audience: 'members' }))
        .use(routes('/x').get('/', ({ user }) => user.id))
      const good = await sign(
        { sub: 'u-1' },
        { secret: SECRET, issuer: 'library', audience: 'members' },
      )
      const wrong = await sign(
        { sub: 'u-1' },
        { secret: SECRET, issuer: 'someone-else', audience: 'members' },
      )
      const get = (t: string) =>
        strict.handle(
          new Request('http://localhost/x/', { headers: { authorization: `Bearer ${t}` } }),
        )
      expect((await get(good)).status).toBe(200)
      expect((await get(wrong)).status).toBe(401)
    })

    it('user() maps claims however the app wants', async () => {
      const mapped = createApp({ logger: { level: 'silent' } })
        .use(jwt({ secret: SECRET, user: (claims) => ({ id: `user:${claims.sub}` }) }))
        .use(routes('/x').get('/', ({ user }) => user.id))
      const res = await mapped.handle(
        new Request('http://localhost/x/', {
          headers: { authorization: `Bearer ${await token({})}` },
        }),
      )
      expect(await res.text()).toBe('user:u-1')
    })

    it('needs a secret or a jwks url, and says so', () => {
      expect(() => jwt({})).toThrow(/secret.*jwks|jwks.*secret/s)
    })
  })
})
