import { describe, expect, it } from 'bun:test'
import { createApp, currentUser, errors, routes, t } from '../src'
import { setAuthProvider } from '../src/auth/provider'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
type Handle = { handle: (r: Request) => Response | Promise<Response> }
const call = async (app: Handle, path: string, init: RequestInit = {}, user?: string) => {
  const headers = new Headers(init.headers)
  if (user) headers.set('x-user', user)
  const r = await app.handle(new Request(`http://localhost${path}`, { ...init, headers }))
  const text = await r.text()
  let body: Json = text
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: r.status, body, headers: r.headers }
}

/** Stand-in auth provider: `x-user: id:role`. */
function withStubAuth<const App extends object>(app: App): App {
  setAuthProvider(app, {
    getSession: (request) => {
      const raw = request.headers.get('x-user')
      if (!raw) return null
      const [id, role] = raw.split(':')
      return { user: { id: id as string, role } as never }
    },
  })
  return app
}

const LoanError = errors({ LIMIT_REACHED: [409, 'Too many'] })

const loans = routes('/loans', { errors: LoanError })
  .get('/', ({ user }) => ({ who: user.id }))
  .get('/open', () => ({ me: currentUser()?.id ?? null }), { public: true })
  .get('/admin', () => 'secret', { role: 'admin' })
  .get('/staff', () => 'staff', { role: ['admin', 'librarian'] as never })
  .post('/', ({ body }) => body, { body: t.Object({ bookId: t.String() }) })

const fines = routes('/fines', { public: true }).get('/', () => ['fine'])
const members = routes('/members').get('/', () => 'members')

const app = withStubAuth(createApp().use(loans).use(fines).use(members))

describe('login by default', () => {
  it('answers 401 in the standard shape without a session', async () => {
    const r = await call(app, '/loans')
    expect(r.status).toBe(401)
    expect(r.body).toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED', error: 'Unauthorized' })
    expect(typeof r.body.requestId).toBe('string')
  })

  it('passes the user to the handler', async () => {
    expect((await call(app, '/loans', {}, 'u1:member')).body).toEqual({ who: 'u1' })
  })

  it('checks login before validating the body', async () => {
    const r = await call(app, '/loans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(r.status).toBe(401)
  })

  it('lets public routes through, and currentUser() still sees an optional user', async () => {
    expect((await call(app, '/loans/open')).body).toEqual({ me: null })
    expect((await call(app, '/loans/open', {}, 'u2:member')).body).toEqual({ me: 'u2' })
  })

  it('a public module has no login requirement', async () => {
    expect((await call(app, '/fines')).status).toBe(200)
  })

  it('does not leak the public marker or the guard into sibling modules', async () => {
    expect((await call(app, '/members')).status).toBe(401)
    expect((await call(app, '/members', {}, 'u1:member')).status).toBe(200)
  })

  it('answers 401 when no auth provider is installed at all', async () => {
    const bare = createApp().use(routes('/x').get('/', () => 'x'))
    expect((await call(bare, '/x')).status).toBe(401)
  })

  it('two apps do not share their auth provider', async () => {
    const other = createApp().use(routes('/loans').get('/', ({ user }) => user.id))
    expect((await call(other, '/loans', {}, 'u1:member')).status).toBe(401)
  })
})

describe('role', () => {
  it('403 FORBIDDEN for the wrong role, 200 for the right one', async () => {
    const no = await call(app, '/loans/admin', {}, 'u1:member')
    expect(no.status).toBe(403)
    expect(no.body.code).toBe('FORBIDDEN')
    expect((await call(app, '/loans/admin', {}, 'u1:admin')).status).toBe(200)
  })

  it('accepts a list of roles', async () => {
    expect((await call(app, '/loans/staff', {}, 'u1:librarian')).status).toBe(200)
    expect((await call(app, '/loans/staff', {}, 'u1:member')).status).toBe(403)
  })

  it('401 (not 403) when nobody is logged in', async () => {
    expect((await call(app, '/loans/admin')).status).toBe(401)
  })

  it('reads roles from a roles array on the user too', async () => {
    const a = createApp().use(routes('/r').get('/', () => 'ok', { role: 'admin' }))
    setAuthProvider(a, {
      getSession: () => ({ user: { id: '1', roles: ['member', 'admin'] } as never }),
    })
    expect((await call(a, '/r')).status).toBe(200)
  })
})

describe('tag and module errors', () => {
  it('puts the default or given tag on every route', () => {
    const find = (a: object, path: string) =>
      (a as { routes: { path: string; hooks?: { detail?: { tags?: string[] } } }[] }).routes.find(
        (r) => r.path === path,
      )
    expect(find(app, '/loans/open')?.hooks?.detail?.tags).toEqual(['Loans'])
    const tagged = routes('/x', { tag: 'Books' }).get('/', () => 1)
    expect(find(tagged, '/x/')?.hooks?.detail?.tags).toEqual(['Books'])
    expect(
      find(
        routes('/:id/items').get('/', () => 1),
        '/:id/items/',
      )?.hooks?.detail?.tags,
    ).toEqual(['Items'])
  })

  it('a thrown module error still renders in the standard shape', async () => {
    const a = withStubAuth(
      createApp().use(
        routes('/loans', { errors: LoanError }).get('/', () => {
          throw LoanError.LIMIT_REACHED()
        }),
      ),
    )
    const r = await call(a, '/loans', {}, 'u:member')
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('LIMIT_REACHED')
  })
})

describe('timeout', () => {
  const slow = routes('/slow', { public: true })
    .get(
      '/short',
      async () => {
        await Bun.sleep(200)
        return 'late'
      },
      { timeout: '50ms' },
    )
    .get(
      '/fast',
      async () => {
        await Bun.sleep(10)
        return 'ok'
      },
      { timeout: '1s' },
    )
    .get('/sync', () => 'sync')
  const a = createApp().use(slow)

  it('answers 408 REQUEST_TIMEOUT when the route runs too long', async () => {
    const r = await call(a, '/slow/short', { headers: { 'x-request-id': 'req-t' } })
    expect(r.status).toBe(408)
    expect(r.body).toMatchObject({ statusCode: 408, code: 'REQUEST_TIMEOUT', requestId: 'req-t' })
  })

  it('lets a route that finishes in time answer normally', async () => {
    const r = await call(a, '/slow/fast')
    expect([r.status, r.body]).toEqual([200, 'ok'])
    expect((await call(a, '/slow/sync')).body).toBe('sync')
  })

  it('rejects a bad duration when the route is defined, with a clear message', () => {
    expect(() => routes('/x').get('/', () => 1, { timeout: '10 seconds' as never })).toThrow(
      "'10 seconds' is not a duration",
    )
  })
})

describe('cache', () => {
  const a = createApp().use(
    routes('/books', { public: true })
      .get('/', () => [{ id: 1 }], { cache: { maxAge: '1m', vary: ['accept-language'] } })
      .get('/text', () => 'plain', { cache: { maxAge: 30 } })
      .post('/', () => ({ id: 2 }), { cache: { maxAge: 30 } }),
  )

  it('sets Cache-Control, Vary and an ETag', async () => {
    const r = await call(a, '/books')
    expect(r.headers.get('cache-control')).toBe('public, max-age=60')
    expect(r.headers.get('vary')).toBe('accept-language')
    expect(r.headers.get('etag')).toMatch(/^W\/"[a-z0-9]+"$/)
    expect(r.body).toEqual([{ id: 1 }])
  })

  it('answers 304 with no body when If-None-Match matches', async () => {
    const first = await call(a, '/books')
    const again = await call(a, '/books', {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    })
    expect(again.status).toBe(304)
    expect(again.body).toBe('')
    expect(again.headers.get('etag')).toBe(first.headers.get('etag'))
    const stale = await call(a, '/books', { headers: { 'if-none-match': 'W/"nope"' } })
    expect(stale.status).toBe(200)
  })

  it('numbers mean seconds', async () => {
    expect((await call(a, '/books/text')).headers.get('cache-control')).toBe('public, max-age=30')
  })

  it('uses private for a logged-in user and skips non-GET', async () => {
    const priv = withStubAuth(
      createApp().use(routes('/me').get('/', () => ({ a: 1 }), { cache: { maxAge: 10 } })),
    )
    expect((await call(priv, '/me', {}, 'u:member')).headers.get('cache-control')).toBe(
      'private, max-age=10',
    )
    const post = await call(a, '/books', { method: 'POST' })
    expect(post.status).toBe(201)
    expect(post.headers.get('cache-control')).toBeNull()
  })
})

describe('role runs before validation', () => {
  it('a user without the role gets 403 even for an invalid body', async () => {
    const guarded = createApp().use(
      routes('/staff').post('/', ({ body }) => body, {
        role: 'admin',
        body: t.Object({ n: t.Number() }),
      }),
    )
    setAuthProvider(guarded, {
      getSession: () => ({ user: { id: 'u', role: 'member' } as never }),
    })
    const r = await guarded.handle(
      new Request('http://localhost/staff', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(r.status).toBe(403)
  })
})
