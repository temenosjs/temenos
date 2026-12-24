// The CSRF check's "the page is of this site" test: host and scheme, and when the forwarded host
// is believed.
import { describe, expect, it } from 'bun:test'
import { createApp, routes } from '../src'
import { setAuthProvider } from '../src/auth/provider'

const quiet = { logger: { level: 'silent' } } as const

function library(security: NonNullable<Parameters<typeof createApp>[0]>['security'] = {}) {
  const app = createApp({ ...quiet, security: { rateLimit: false, ...security } }).use(
    routes('/fines').post('/', () => ({ paid: true })),
  )
  setAuthProvider(app, {
    cookieBased: true,
    getSession: () => ({ user: { id: 'u1' } as never }),
  })
  return app
}

const pay = async (
  app: ReturnType<typeof library>,
  headers: Record<string, string>,
  url = 'http://library.example/fines/',
) =>
  (
    await app.handle(
      new Request(url, { method: 'POST', headers: { cookie: 'session=1', ...headers } }),
    )
  ).status

describe('the origin of the site itself', () => {
  it('is its host, over http or https', async () => {
    const app = library()
    expect(await pay(app, { origin: 'https://library.example' })).toBe(201)
    expect(await pay(app, { origin: 'http://library.example' })).toBe(201)
    expect(await pay(app, { origin: 'https://library.example:8443' })).toBe(403)
    expect(await pay(app, { origin: 'https://library.example.evil.example' })).toBe(403)
    expect(await pay(app, { origin: 'null' })).toBe(403)
  })

  it('never has another scheme', async () => {
    const app = library()
    for (const origin of [
      'ftp://library.example',
      'chrome-extension://library.example',
      'file://library.example',
    ])
      expect(await pay(app, { origin })).toBe(403)
  })

  it('is not http when this server serves TLS', async () => {
    const app = library()
    const url = 'https://library.example/fines/'
    expect(await pay(app, { origin: 'https://library.example' }, url)).toBe(201)
    expect(await pay(app, { origin: 'http://library.example' }, url)).toBe(403)
    expect(await pay(app, { referer: 'http://library.example/page' }, url)).toBe(403)
  })

  it('is not http when the trusted proxy says the site is served over TLS', async () => {
    const trusting = library({ trustProxy: 1 })
    const https = { 'x-forwarded-proto': 'https' }
    expect(await pay(trusting, { ...https, origin: 'http://library.example' })).toBe(403)
    expect(await pay(trusting, { ...https, origin: 'https://library.example' })).toBe(201)
    expect(
      await pay(trusting, { 'x-forwarded-proto': 'http, https', origin: 'http://library.example' }),
    ).toBe(403)
    // a proxy that says http: an https page of the host is still the site's
    expect(
      await pay(trusting, { 'x-forwarded-proto': 'http', origin: 'https://library.example' }),
    ).toBe(201)
    // without trustProxy the header is anybody's word and decides nothing
    expect(await pay(library(), { ...https, origin: 'http://library.example' })).toBe(201)
  })

  it('is the forwarded host for a page of the site, not for a page the browser calls cross-site', async () => {
    for (const app of [library(), library({ trustProxy: 1 })]) {
      const through = { host: 'api.internal:3000', 'x-forwarded-host': 'www.library.example' }
      const page = { ...through, origin: 'https://www.library.example' }
      expect(await pay(app, page)).toBe(201)
      expect(await pay(app, { ...page, 'sec-fetch-site': 'same-origin' })).toBe(201)
      expect(await pay(app, { ...through, origin: 'https://evil.example' })).toBe(403)
      const forged = {
        host: 'api.internal:3000',
        'x-forwarded-host': 'evil.example',
        origin: 'https://evil.example',
      }
      expect(await pay(app, { ...forged, 'sec-fetch-site': 'cross-site' })).toBe(403)
      expect(await pay(app, { ...forged, 'sec-fetch-site': 'same-site' })).toBe(403)
    }
  })

  it('an origin on the list passes as before, whatever the browser calls it', async () => {
    const app = library({ csrf: { origins: ['https://desk.library.example'] } })
    expect(
      await pay(app, { origin: 'https://desk.library.example', 'sec-fetch-site': 'same-site' }),
    ).toBe(201)
  })
})
