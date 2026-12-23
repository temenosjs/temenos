import { afterEach, describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { createApp, routes } from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { TemenosConfigError } from '../src/errors/config-error'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' } } as const

const ORIGIN = 'https://app.example.com'

const members = routes('/members')
  .get('/', () => ({ ok: true }))
  .post('/', () => ({ created: true }))
  .post('/webhook', () => ({ hook: true }), { csrf: false })
  .get('/raw', () => new Response('raw', { status: 200 }))

function build(
  security?: Parameters<typeof createApp>[0] extends infer O ? O : never,
  cookie = true,
) {
  const app = createApp({ ...quiet, ...(security as object) }).use(members)
  setAuthProvider(app, {
    cookieBased: cookie,
    getSession: (request) =>
      request.headers.has('x-user') ? { user: { id: 'u1' } as never } : null,
  })
  return app
}

const call = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init: RequestInit = {},
) =>
  Promise.resolve(
    app.handle(
      new Request(`http://localhost${path}`, {
        ...init,
        headers: { 'x-user': 'u1', ...(init.headers as Record<string, string>) },
      }),
    ),
  )

const env = process.env.NODE_ENV ?? 'test'
afterEach(() => {
  process.env.NODE_ENV = env
})

describe('security headers', () => {
  it('are on success, error, 404 and passthrough responses', async () => {
    const app = build()
    for (const res of [
      await call(app, '/members/'),
      await app.handle(new Request('http://localhost/members/')), // 401
      await call(app, '/nowhere'),
      await call(app, '/members/raw'),
    ]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('x-frame-options')).toBe('DENY')
      expect(res.headers.get('referrer-policy')).toBe('no-referrer')
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin')
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin')
      expect(res.headers.get('origin-agent-cluster')).toBe('?1')
      expect(res.headers.get('x-dns-prefetch-control')).toBe('off')
      expect(res.headers.get('x-permitted-cross-domain-policies')).toBe('none')
      expect(res.headers.get('x-xss-protection')).toBe('0')
    }
  })

  it('send HSTS only in production', async () => {
    expect((await call(build(), '/members/')).headers.get('strict-transport-security')).toBeNull()
    process.env.NODE_ENV = 'production'
    const res = await call(build(), '/members/')
    expect(res.headers.get('strict-transport-security')).toContain('max-age=')
  })

  it('leave the CSP off the API reference, which needs scripts', async () => {
    const app = build()
    const res = await call(app, '/docs')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('can be overridden, dropped one by one, or turned off', async () => {
    const some = build({
      security: { headers: { 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': false } },
    })
    const res = await call(some, '/members/')
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(res.headers.get('referrer-policy')).toBeNull()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const none = await call(build({ security: { headers: false } }), '/members/')
    expect(none.headers.get('x-content-type-options')).toBeNull()
  })
})

describe('CORS', () => {
  const cors = { security: { cors: { origins: [ORIGIN], credentials: true } } }

  it('sends no CORS headers unless configured', async () => {
    const res = await call(build(), '/members/', { headers: { origin: ORIGIN } })
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('echoes an allowed origin, with credentials and Vary', async () => {
    const res = await call(build(cors), '/members/', { headers: { origin: ORIGIN } })
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
    expect(res.headers.get('vary')).toContain('Origin')
  })

  it('says nothing to an origin that is not allowed', async () => {
    const res = await call(build(cors), '/members/', {
      headers: { origin: 'https://evil.example' },
    })
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('also marks error responses, so the browser can read the 401', async () => {
    const res = await build(cors).handle(
      new Request('http://localhost/members/', { headers: { origin: ORIGIN } }),
    )
    expect(res.status).toBe(401)
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  })

  it('answers a preflight without logging in or reaching a route', async () => {
    const res = await build(cors).handle(
      new Request('http://localhost/members/', {
        method: 'OPTIONS',
        headers: {
          origin: ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-trace',
        },
      }),
    )
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(res.headers.get('access-control-allow-methods')).toContain('POST')
    expect(res.headers.get('access-control-allow-headers')).toBe('content-type,x-trace')
    expect(res.headers.get('access-control-max-age')).toBeTruthy()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('refuses a preflight from another origin by leaving the allow headers off', async () => {
    const res = await build(cors).handle(
      new Request('http://localhost/members/', {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
      }),
    )
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('access-control-allow-methods')).toBeNull()
  })

  it("'*' without credentials answers '*'", async () => {
    const res = await call(build({ security: { cors: { origins: ['*'] } } }), '/members/', {
      headers: { origin: 'https://anything.example' },
    })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })
})

describe('CSRF for cookie sessions', () => {
  const cors = { security: { cors: { origins: [ORIGIN], credentials: true } } }
  const post = (
    app: ReturnType<typeof build>,
    headers: Record<string, string>,
    path = '/members/',
  ) => call(app, path, { method: 'POST', headers: { cookie: 'session=abc', ...headers } })

  it('blocks a cookie POST from a foreign origin', async () => {
    const res = await post(build(cors), { origin: 'https://evil.example' })
    expect(res.status).toBe(403)
    const body = (await res.json()) as Json
    expect(body.code).toBe('CSRF_REJECTED')
  })

  it('lets an allowed origin and the same origin through', async () => {
    expect((await post(build(cors), { origin: ORIGIN })).status).toBe(201)
    expect((await post(build(cors), { origin: 'http://localhost' })).status).toBe(201)
  })

  it('lets a page of the site through that a proxy answers for, and no other', async () => {
    const site = { 'x-forwarded-host': 'library.example.com' }
    expect(
      (await post(build(cors), { ...site, origin: 'https://library.example.com' })).status,
    ).toBe(201)
    expect((await post(build(cors), { ...site, origin: 'https://evil.example' })).status).toBe(403)
    expect(
      (
        await post(build(cors), {
          'x-forwarded-host': 'a.example, b.example',
          origin: 'https://b.example',
        })
      ).status,
    ).toBe(403)
  })

  it('treats a request with no Origin as fine unless the browser says cross-site', async () => {
    expect((await post(build(cors), {})).status).toBe(201)
    expect((await post(build(cors), { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  })

  it('never blocks safe methods', async () => {
    const res = await call(build(cors), '/members/', {
      headers: { cookie: 'session=abc', origin: 'https://evil.example' },
    })
    expect(res.status).toBe(200)
  })

  it('does nothing without a cookie: there is no ambient login to ride', async () => {
    const res = await call(build(cors), '/members/', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    })
    expect(res.status).toBe(201)
  })

  it('is off for bearer-token providers (cookieBased false)', async () => {
    const res = await post(build(cors, false), { origin: 'https://evil.example' })
    expect(res.status).toBe(201)
  })

  it('can be turned off for one route', async () => {
    const res = await post(build(cors), { origin: 'https://evil.example' }, '/members/webhook')
    expect(res.status).toBe(201)
  })

  it('can be turned off for the app, or given its own origins', async () => {
    expect(
      (await post(build({ security: { csrf: false } }), { origin: 'https://evil.example' })).status,
    ).toBe(201)
    const own = build({ security: { csrf: { origins: ['https://admin.example.com'] } } })
    expect((await post(own, { origin: 'https://admin.example.com' })).status).toBe(201)
    expect((await post(own, { origin: ORIGIN })).status).toBe(403)
  })

  it('falls back to the Referer when there is no Origin', async () => {
    const res = await post(build(cors), { referer: 'https://evil.example/page' })
    expect(res.status).toBe(403)
  })
})

describe('startup checks', () => {
  it("refuses '*' with credentials in production, naming the fix", () => {
    process.env.NODE_ENV = 'production'
    expect(() => createApp({ security: { cors: { origins: ['*'], credentials: true } } })).toThrow(
      TemenosConfigError,
    )
    expect(() => createApp({ security: { cors: { origins: ['*'], credentials: true } } })).toThrow(
      /list the origins/,
    )
  })

  it("allows '*' with credentials outside production (the origin is echoed)", async () => {
    const app = createApp({
      ...quiet,
      security: { cors: { origins: ['*'], credentials: true } },
    }).use(members)
    const res = await call(app, '/members/', { headers: { origin: ORIGIN } })
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  })

  it('rejects an origin that is not an origin', () => {
    expect(() => createApp({ security: { cors: { origins: ['app.example.com'] } } })).toThrow(
      /origin/,
    )
    expect(() => createApp({ security: { cors: { origins: ['https://a.com/path'] } } })).toThrow(
      /origin/,
    )
  })

  it('accepts a trailing slash, as env URLs often have one', async () => {
    const app = createApp({ ...quiet, security: { cors: { origins: [`${ORIGIN}/`] } } }).use(
      members,
    )
    const res = await call(app, '/members/', { headers: { origin: ORIGIN } })
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  })

  it("rejects '*' as a CSRF origin: that is csrf: false", () => {
    expect(() => createApp({ security: { csrf: { origins: ['*'] } } })).toThrow(/csrf: false/)
  })

  it('keeps each app separate', async () => {
    const a = createApp({ ...quiet, security: { cors: { origins: [ORIGIN] } } }).use(members)
    const b = createApp(quiet).use(members)
    expect(
      (await call(a, '/members/', { headers: { origin: ORIGIN } })).headers.get(
        'access-control-allow-origin',
      ),
    ).toBe(ORIGIN)
    expect(
      (await call(b, '/members/', { headers: { origin: ORIGIN } })).headers.get(
        'access-control-allow-origin',
      ),
    ).toBeNull()
  })
})

void Elysia
