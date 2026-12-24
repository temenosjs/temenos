// A route's own options (`public`, `csrf`, `rateLimit`) are read from the route that answers the
// request: the one declared for its method, and an `.all()` route only when there is none.
import { describe, expect, it } from 'bun:test'
import { createApp, routes } from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { routeFor } from '../src/elysia/route-method'

const quiet = { logger: { level: 'silent' }, security: { rateLimit: false } } as const

function library(options: Parameters<typeof createApp>[0] = quiet) {
  const fines = routes('/fines')
    .all('/first', () => 'ALL', { public: true, csrf: false, rateLimit: false })
    .post('/first', () => 'POST')
    .get('/second', () => 'GET')
    .all('/second', () => 'ALL', { public: true })
    .get('/open', () => 'OPEN', { public: true })
    .get('/open/:id', ({ params }) => `OPEN ${params.id}`, { public: true })
    .get('/closed', () => 'CLOSED')
    .post('/limited', () => 'LIMITED', { public: true, rateLimit: { max: 2, per: '1m' } })
    .all('/limited', () => 'ALL', { public: true, rateLimit: false })
  const app = createApp(options).use(fines)
  setAuthProvider(app, {
    cookieBased: true,
    getSession: (request) =>
      request.headers.has('x-user') ? { user: { id: 'u1' } as never } : null,
  })
  return app
}

const send = (app: ReturnType<typeof library>, method: string, path: string, headers = {}) =>
  Promise.resolve(app.handle(new Request(`http://localhost${path}`, { method, headers })))

describe('the options of the route that answers', () => {
  it('a private route stays private next to a public .all() route on the same path', async () => {
    const app = library()
    expect((await send(app, 'POST', '/fines/first')).status).toBe(401)
    expect((await send(app, 'GET', '/fines/second')).status).toBe(401)
    // the methods without a route of their own are the .all() route's
    expect((await send(app, 'GET', '/fines/first')).status).toBe(200)
    expect((await send(app, 'PUT', '/fines/first')).status).toBe(200)
    expect((await send(app, 'DELETE', '/fines/second')).status).toBe(200)
    // asked again: the answer is remembered per method
    expect((await send(app, 'POST', '/fines/first')).status).toBe(401)
    expect((await send(app, 'POST', '/fines/first', { 'x-user': 'u1' })).status).toBe(201)
  })

  it('the cross-site check of a route is not switched off by an .all() route beside it', async () => {
    const app = library()
    const crossSite = { 'x-user': 'u1', cookie: 'session=1', origin: 'https://evil.example' }
    expect((await send(app, 'POST', '/fines/first', crossSite)).status).toBe(403)
    expect((await send(app, 'PUT', '/fines/first', crossSite)).status).toBe(200)
  })

  it('the rate limit of a route is not switched off by an .all() route beside it', async () => {
    const app = library({ logger: { level: 'silent' } })
    const statuses: number[] = []
    for (let i = 0; i < 3; i++) statuses.push((await send(app, 'POST', '/fines/limited')).status)
    expect(statuses).toEqual([201, 201, 429])
  })

  it('HEAD is judged as the GET route that answers it', async () => {
    const app = library().listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const base = `http://127.0.0.1:${app.server?.port}`
      for (const path of ['/fines/open', '/fines/open/7']) {
        const get = await fetch(`${base}${path}`)
        const head = await fetch(`${base}${path}`, { method: 'HEAD' })
        expect(get.status).toBe(200)
        expect(head.status).toBe(200)
        expect(await head.text()).toBe('')
      }
      expect((await fetch(`${base}/fines/closed`, { method: 'HEAD' })).status).toBe(401)
      expect((await fetch(`${base}/fines/second`, { method: 'HEAD' })).status).toBe(401)
    } finally {
      await app.stop(true)
    }
  })

  it('routeFor: the method, then GET for HEAD, then ALL', () => {
    const list = [
      { method: 'ALL', path: '/a' },
      { method: 'GET', path: '/a' },
      { method: 'POST', path: '/a' },
      { method: 'ALL', path: '/b' },
    ]
    expect(routeFor(list, 'POST', '/a')?.method).toBe('POST')
    expect(routeFor(list, 'HEAD', '/a')?.method).toBe('GET')
    expect(routeFor(list, 'PUT', '/a')?.method).toBe('ALL')
    expect(routeFor(list, 'HEAD', '/b')?.method).toBe('ALL')
    expect(routeFor(list, 'GET', '/c')).toBeUndefined()
  })
})
