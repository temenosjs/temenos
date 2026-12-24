import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, routes, runWithContext } from 'temenos'
import { google, oauth } from '../src'

/** A stand-in for the provider: every code is good. */
let provider: ReturnType<typeof Bun.serve>

beforeAll(() => {
  process.env.SESSION_SECRET = 'a-session-secret-that-is-long-enough-0123'
  provider = Bun.serve({
    port: 0,
    fetch: (request) => {
      if (new URL(request.url).pathname === '/token') {
        return Response.json({ access_token: 'token-good', token_type: 'bearer' })
      }
      return Response.json({ sub: 'g-1', email: 'ada@example.com', email_verified: true })
    },
  })
})
afterAll(() => provider.stop(true))

const saved = { NODE_ENV: process.env.NODE_ENV, APP_URL: process.env.APP_URL }
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

const at = (path: string) => `http://localhost:${provider.port}${path}`
const build = (options: { baseUrl?: string; redirectTo?: string } = {}) =>
  createApp({ logger: { level: 'silent' } })
    .use(
      oauth({
        providers: [
          google({
            clientId: 'gid',
            clientSecret: 'gsecret',
            endpoints: {
              authorize: at('/authorize'),
              token: at('/token'),
              userinfo: at('/userinfo'),
            },
          }),
        ],
        onLogin: (profile) => ({ id: `m-${profile.id}` }),
        ...options,
      }),
    )
    .use(routes('/members').get('/me', ({ user }) => ({ id: user.id })))

const flowCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')

/** The login and the callback, as a browser runs them; `redirect` is sent as written. */
async function signIn(app: ReturnType<typeof build>, redirect: string, host = 'localhost') {
  const login = await app.handle(
    new Request(`http://${host}/auth/google/login?redirect=${encodeURIComponent(redirect)}`),
  )
  const target = new URL(login.headers.get('location') as string)
  const callback = await app.handle(
    new Request(
      `http://${host}/auth/google/callback?code=good&state=${target.searchParams.get('state')}`,
      { headers: { cookie: flowCookie(login) } },
    ),
  )
  return { login, target, callback }
}

describe('where a sign-in lands', () => {
  it('writes a path with characters outside ASCII in a form a Location header takes', async () => {
    const app = build()
    for (const [given, landed] of [
      ['/shelves/é', '/shelves/%C3%A9'],
      ['/shelves/書庫?tab=新着', '/shelves/%E6%9B%B8%E5%BA%AB?tab=%E6%96%B0%E7%9D%80'],
      ['/shelves/%C3%A9?q=a%20b', '/shelves/%C3%A9?q=a%20b'],
      ['/／other.example', '/%EF%BC%8Fother.example'],
    ]) {
      const { callback } = await signIn(app, given as string)
      expect([given, callback.status, callback.headers.get('location')]).toEqual([
        given,
        302,
        landed,
      ])
      expect(callback.headers.getSetCookie().some((c) => c.startsWith('temenos_session='))).toBe(
        true,
      )
    }
  })

  it('encodes the redirectTo option the same way', async () => {
    const app = build({ redirectTo: '/willkommen/straße' })
    const login = await app.handle(new Request('http://localhost/auth/google/login'))
    const target = new URL(login.headers.get('location') as string)
    const callback = await app.handle(
      new Request(
        `http://localhost/auth/google/callback?code=good&state=${target.searchParams.get('state')}`,
        { headers: { cookie: flowCookie(login) } },
      ),
    )
    expect(callback.headers.get('location')).toBe('/willkommen/stra%C3%9Fe')
    // a value no address can hold is not used at all
    const broken = await signIn(build({ redirectTo: '/shelves/\ud800' }), '')
    expect([broken.callback.status, broken.callback.headers.get('location')]).toEqual([302, '/'])
  })
})

describe("the app's own address in production", () => {
  const start = (app: ReturnType<typeof build>) => runWithContext(app, () => 'started')

  it('must be configured: the app does not start without APP_URL or baseUrl', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.APP_URL
    await expect(start(build())).rejects.toThrow(/APP_URL/)
  })

  it('is the configured one, whatever Host a request names', async () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_URL = 'https://library.example'
    const { target, login } = await signIn(build(), '/', 'other.example')
    expect(target.searchParams.get('redirect_uri')).toBe(
      'https://library.example/auth/google/callback',
    )
    expect(login.headers.getSetCookie()[0]).toContain('; Secure')
    delete process.env.APP_URL
    const viaOption = await signIn(
      build({ baseUrl: 'https://books.example' }),
      '/',
      'other.example',
    )
    expect(viaOption.target.searchParams.get('redirect_uri')).toBe(
      'https://books.example/auth/google/callback',
    )
  })

  it('stays convenient while developing: the address of the request is used', async () => {
    delete process.env.APP_URL
    process.env.NODE_ENV = 'development'
    const { target } = await signIn(build(), '/')
    expect(target.searchParams.get('redirect_uri')).toBe('http://localhost/auth/google/callback')
  })

  it('reads an empty APP_URL as not set', async () => {
    process.env.APP_URL = ''
    process.env.NODE_ENV = 'development'
    const { target } = await signIn(build(), '/')
    expect(target.searchParams.get('redirect_uri')).toBe('http://localhost/auth/google/callback')
    process.env.NODE_ENV = 'production'
    await expect(start(build())).rejects.toThrow(/APP_URL/)
  })
})
