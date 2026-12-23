import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { apiProxy } from '../src/frontend'

/** An API that answers every path, so what the proxy keeps inside shows as 404. */
let api: ReturnType<typeof Bun.serve>
const asked: string[] = []
beforeAll(() => {
  api = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url)
      asked.push(pathname)
      const headers = new Headers({ 'content-type': 'application/json' })
      if (pathname === '/catalog') headers.set('cache-control', 'public, max-age=60')
      return new Response('{"ok":true}', { headers })
    },
  })
})
afterAll(() => api.stop(true))

const site = (path: string, init?: RequestInit) =>
  new Request(`https://library.example${path}`, init)

describe('apiProxy()', () => {
  it("keeps the API reference and the services' own routes inside, however they are written", async () => {
    const proxy = apiProxy({ url: `http://localhost:${api.port}` })
    for (const path of [
      '/docs',
      '/docs/json',
      '/internal/stats',
      '/internal',
      '/%69nternal/stats',
      '//docs',
      '/a/../docs/json',
    ])
      expect([path, (await proxy(site(`/api${path}`))).status]).toEqual([path, 404])
    expect(asked).toEqual([])
    // other routes that only begin alike pass
    expect((await proxy(site('/api/documents'))).status).toBe(200)
    expect((await proxy(site('/api/internals'))).status).toBe(200)
  })

  it('an answer to a logged-in request is not to be stored, unless the API says how', async () => {
    const proxy = apiProxy({ url: `http://localhost:${api.port}` })
    const cache = async (path: string, headers: Record<string, string> = {}) =>
      (await proxy(site(path, { headers }))).headers.get('cache-control')
    expect(await cache('/api/me', { cookie: 'session=1' })).toBe('no-store')
    expect(await cache('/api/me', { authorization: 'Bearer token' })).toBe('no-store')
    expect(await cache('/api/me')).toBeNull()
    expect(await cache('/api/catalog', { cookie: 'session=1' })).toBe('public, max-age=60')
  })
})
