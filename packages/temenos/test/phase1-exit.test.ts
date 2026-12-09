import { describe, expect, it } from 'bun:test'
import { Auth, createApp, definePlugin, routes } from '../src'
import { testApp } from '../src/testing'
import { buildApp } from './fixtures/library/app'
import { sent } from './fixtures/library/sms-outbox'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const send = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init: RequestInit & { user?: object } = {},
) => {
  const { user, ...rest } = init
  const headers = new Headers(rest.headers)
  if (rest.body) headers.set('content-type', 'application/json')
  if (user) headers.set('x-user', JSON.stringify(user))
  const r = await app.handle(new Request(`http://localhost${path}`, { ...rest, headers }))
  const text = await r.text()
  let body: Json = text
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: r.status, body, headers: r.headers }
}
const post = (body: unknown, user?: object) =>
  ({ method: 'POST', body: JSON.stringify(body), ...(user ? { user } : {}) }) as const

// A real app: a plugin installs the Auth contract through the fixture's header-based provider.

const headerAuth = definePlugin({
  name: 'header-auth',
  provides: Auth,
  setup: ({ provide }) =>
    provide(Auth, {
      getSession: (request) => {
        const raw = request.headers.get('x-user')
        return raw ? { user: JSON.parse(raw) } : null
      },
    }),
})
const build = () => buildApp().use(headerAuth())
const librarian = { id: 'u-lib', role: 'librarian' }
const member = { id: 'u-mem', role: 'member' }

describe('Phase 1 exit: the fixture app (members + loans + a plugin)', () => {
  const app = build()

  describe('validation', () => {
    it('trims and normalizes, and answers 201 with ISO dates and only schema fields', async () => {
      const r = await send(
        app,
        '/members',
        post(
          { name: '  Ann  ', email: ' Ann@Example.com ', phone: '098765 43210', extra: 1 },
          librarian,
        ),
      )
      expect(r.status).toBe(201)
      expect(r.body).toEqual({
        id: 'm-1',
        name: 'Ann',
        email: 'ann@example.com',
        phone: '+919876543210',
        joinedAt: '2026-01-02T03:04:05.000Z',
      })
    })

    it('answers 400 VALIDATION_FAILED with a field list', async () => {
      const r = await send(
        app,
        '/members',
        post({ name: '', email: 'nope', phone: '1' }, librarian),
      )
      expect(r.status).toBe(400)
      expect(r.body.code).toBe('VALIDATION_FAILED')
      expect(r.body.requestId).toBeString()
      expect(r.body.fields.map((f: { path: string }) => f.path).sort()).toEqual([
        'email',
        'name',
        'phone',
      ])
    })

    it('coerces query values and applies defaults', async () => {
      const r = await send(app, '/loans?limit=5', { user: member })
      expect(r.status).toBe(200)
      expect(r.body.meta).toEqual({ page: 1, limit: 5, total: 1, totalPages: 1 })
    })

    it('rejects a malformed id', async () => {
      const r = await send(app, '/members/not-a-uuid', { user: librarian })
      expect(r.status).toBe(400)
    })
  })

  describe('login and roles', () => {
    it('401 without a user, 403 for the wrong role, public routes stay open', async () => {
      expect((await send(app, '/loans')).status).toBe(401)
      expect((await send(app, '/members', post({}, member))).status).toBe(403)
      expect((await send(app, '/loans/catalog')).status).toBe(200)
    })
  })

  describe('typed errors and safe failures', () => {
    it('answers the declared error with its code and status', async () => {
      const r = await send(app, '/loans', post({ bookId: 'book-1' }, member))
      expect(r.status).toBe(409)
      expect(r.body).toMatchObject({
        statusCode: 409,
        code: 'ALREADY_BORROWED',
        message: 'This book is already on loan',
      })
      expect(r.body.requestId).toBeString()
    })

    it('unknown routes and unexpected errors answer in the standard shape', async () => {
      const missing = await send(app, '/nowhere')
      expect(missing.body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
      const boom = await send(app, '/loans/boom')
      expect(boom.status).toBe(500)
      expect(boom.body.code).toBe('INTERNAL_SERVER_ERROR')
      expect(JSON.stringify(boom.body)).not.toContain('hunter2')
    })

    it('a slow route answers 408 REQUEST_TIMEOUT', async () => {
      const r = await send(app, '/loans/slow')
      expect(r.status).toBe(408)
      expect(r.body.code).toBe('REQUEST_TIMEOUT')
    })
  })

  describe('response defaults', () => {
    it('DELETE answering nothing is 204', async () => {
      const r = await send(app, '/loans/l-1', { method: 'DELETE', user: member })
      expect(r.status).toBe(204)
    })
  })

  describe('plugin: routes and a contract provider', () => {
    it('serves the plugin route and provides Sms to the app', async () => {
      sent.length = 0
      const r = await send(app, '/loans', post({ bookId: 'book-2' }, member))
      expect(r.status).toBe(201)
      expect(sent).toEqual([{ to: '+919876543210', template: 'loan-created' }])
      expect((await send(app, '/sms-outbox')).body).toEqual({ count: 1 })
    })

    it('the plugin prefix can be moved', async () => {
      const moved = buildApp().use(headerAuth())
      expect(moved.routes.some((r) => r.path.startsWith('/sms-outbox'))).toBe(true)
    })
  })

  describe('OpenAPI at /docs', () => {
    it('describes both modules, the plugin, security and automatic error responses', async () => {
      expect((await send(app, '/docs')).status).toBe(200)
      const spec = (await send(app, '/docs/json')).body
      expect(spec.info.title).toBe('Library API')
      expect(Object.keys(spec.paths)).toEqual(
        expect.arrayContaining([
          '/members/',
          '/members/{id}',
          '/loans/',
          '/loans/{id}',
          '/sms-outbox/',
        ]),
      )
      expect(spec.components.securitySchemes.bearerAuth).toBeDefined()
      const create = spec.paths['/loans/'].post
      expect(create.tags).toEqual(['Loans'])
      expect(create.security).toEqual([{ bearerAuth: [] }])
      expect(Object.keys(create.responses)).toEqual(
        expect.arrayContaining(['201', '400', '401', '409']),
      )
      expect(spec.paths['/loans/catalog'].get.security).toEqual([])
    })
  })

  describe('logging', () => {
    it('writes a request line with the request id', async () => {
      const lines: string[] = []
      const original = process.stdout.write.bind(process.stdout)
      const loud = createApp({ logger: { level: 'info' } }).use(
        routes('/x', { tag: 'X' }).get('/', () => 'ok', { public: true }),
      )
      process.stdout.write = ((chunk: string) => {
        lines.push(String(chunk))
        return true
      }) as never
      try {
        await send(loud, '/x', { headers: { 'x-request-id': 'req-123' } })
        await Bun.sleep(30)
      } finally {
        process.stdout.write = original
      }
      const parsed = lines.map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      expect(parsed.find((l) => l?.msg === 'request')).toMatchObject({
        requestId: 'req-123',
        method: 'GET',
        status: 200,
      })
    })
  })

  describe('testApp: typed client and fakes', () => {
    it('logs in as a user and sees the fake Sms', async () => {
      const t = testApp(build())
      const res = await t
        .as({ id: 'u-mem', role: 'member' } as never)
        .loans.post({ bookId: 'book-2' })
      expect(res.status).toBe(201)
      expect(t.sms.sent).toHaveLength(1)
    })
  })
})
