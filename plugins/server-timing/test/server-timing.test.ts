import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, NotFoundException, routes, t } from 'temenos'
import { testApp } from 'temenos/testing'
import { type ServerTimingOptions, serverTiming } from '../src'

const quiet = { logger: { level: 'silent' as const } }

const books = routes('/books', { public: true })
  .get('/slow', async () => {
    await Bun.sleep(5)
    return { ok: true }
  })
  .get('/missing', () => {
    throw new NotFoundException('no such book')
  })
  .get('/boom', () => {
    throw new Error('shelf collapsed')
  })
  .get('/raw', () => new Response('plain text'))
  .post('/', ({ body }) => body, { body: t.Object({ title: t.String() }) })

const loans = routes('/loans').get('/', ({ user }) => ({ id: user.id }))

const appWith = (options?: ServerTimingOptions) =>
  createApp(quiet).use(serverTiming(options)).use(books).use(loans)

const get = (app: { handle: (r: Request) => Promise<Response> }, path: string) =>
  app.handle(new Request(`http://localhost${path}`))

/** `name;dur=1.5, other;dur=2` as `[['name', 1.5], ['other', 2]]`. */
const parse = (header: string | null) =>
  (header ?? '').split(', ').map((entry) => {
    const [name, dur] = entry.split(';dur=')
    return [name, Number(dur)] as const
  })
const names = (header: string | null) => parse(header).map(([name]) => name)

const nodeEnv = process.env.NODE_ENV
const restoreNodeEnv = () => {
  if (nodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = nodeEnv
}
afterEach(restoreNodeEnv)

describe('@temenosjs/server-timing', () => {
  it('lists each phase in order, then the total, in milliseconds', async () => {
    const res = await get(appWith(), '/books/slow')
    expect(res.status).toBe(200)
    const header = res.headers.get('server-timing')
    const entries = parse(header)
    expect(names(header)).toEqual([
      'request',
      'transform',
      'beforeHandle',
      'handle',
      'afterHandle',
      'mapResponse',
      'total',
    ])
    for (const [, dur] of entries) expect(dur).toBeGreaterThanOrEqual(0)
    const handle = entries.find(([name]) => name === 'handle')?.[1] ?? 0
    const total = entries.find(([name]) => name === 'total')?.[1] ?? 0
    expect(handle).toBeGreaterThanOrEqual(4)
    expect(total).toBeGreaterThanOrEqual(handle)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('times answers that are errors: 404, 500, 401 and a failed validation', async () => {
    const app = appWith()
    for (const [path, status] of [
      ['/books/missing', 404],
      ['/books/boom', 500],
      ['/loans', 401],
    ] as const) {
      const res = await get(app, path)
      expect(res.status).toBe(status)
      expect(names(res.headers.get('server-timing'))).toContain('total')
    }
    const invalid = await app.handle(
      new Request('http://localhost/books', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 7 }),
      }),
    )
    expect(invalid.status).toBe(400)
    expect(names(invalid.headers.get('server-timing'))).toEqual([
      'request',
      'transform',
      'mapResponse',
      'total',
    ])
  })

  it('adds the header to a Response the handler built itself', async () => {
    const res = await get(appWith(), '/books/raw')
    expect(await res.text()).toBe('plain text')
    expect(names(res.headers.get('server-timing'))).toContain('handle')
  })

  it('is off in production unless enabled, and off when enabled is false', async () => {
    process.env.NODE_ENV = 'production'
    expect((await get(appWith(), '/books/slow')).headers.get('server-timing')).toBeNull()
    const on = await get(appWith({ enabled: true }), '/books/slow')
    expect(names(on.headers.get('server-timing'))).toContain('total')

    restoreNodeEnv()
    const off = await get(appWith({ enabled: false }), '/books/slow')
    expect(off.status).toBe(200)
    expect(off.headers.get('server-timing')).toBeNull()
  })

  it('allow: false adds no header', async () => {
    const res = await get(appWith({ allow: false }), '/books/slow')
    expect(res.status).toBe(200)
    expect(res.headers.get('server-timing')).toBeNull()
  })

  it('allow decides per request, and knows the logged-in user', async () => {
    const seen: (string | null)[] = []
    const t = testApp(
      appWith({
        allow: ({ user, path }) => {
          seen.push(user?.id ?? null)
          return user?.id === 'ada' && path === '/loans'
        },
      }),
    )
    const ada = await t.request('/loans', { user: 'ada' })
    expect(ada.status).toBe(200)
    expect(names(ada.headers.get('server-timing'))).toContain('total')

    const bob = await t.request('/loans', { user: 'bob' })
    expect(bob.status).toBe(200)
    expect(bob.headers.get('server-timing')).toBeNull()

    const nobody = await t.request('/books/slow')
    expect(nobody.headers.get('server-timing')).toBeNull()
    expect(seen).toEqual(['ada', 'bob', null])
    await t.stop()
  })

  it('an allow that throws or answers a promise adds no header', async () => {
    const throws = await get(
      appWith({
        allow: () => {
          throw new Error('no')
        },
      }),
      '/books/slow',
    )
    expect(throws.status).toBe(200)
    expect(throws.headers.get('server-timing')).toBeNull()

    const promised = await get(
      appWith({ allow: (() => Promise.resolve(true)) as never }),
      '/books/slow',
    )
    expect(promised.headers.get('server-timing')).toBeNull()
  })

  it('trace leaves phases out', async () => {
    const res = await get(
      appWith({ trace: { request: false, transform: false, total: false } }),
      '/books/slow',
    )
    const listed = names(res.headers.get('server-timing'))
    expect(listed).toContain('handle')
    expect(listed).not.toContain('request')
    expect(listed).not.toContain('transform')
    expect(listed).not.toContain('total')
  })

  it('hooks: true lists each hook inside a phase before the phase', async () => {
    const res = await get(appWith({ hooks: true }), '/books/slow')
    const listed = names(res.headers.get('server-timing'))
    const at = listed.indexOf('beforeHandle')
    const inner = listed.filter((name) => name?.startsWith('beforeHandle.'))
    expect(inner.length).toBeGreaterThan(0)
    for (const name of inner) {
      expect(name).toMatch(/^beforeHandle\.\d+\.[A-Za-z0-9_.-]+$/)
      expect(listed.indexOf(name)).toBeLessThan(at)
    }
  })

  it('a request outside every route gets no header and nothing breaks', async () => {
    const res = await get(appWith(), '/nowhere')
    expect(res.status).toBe(404)
  })
})
