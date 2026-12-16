import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { createApp, definePlugin, errors, routes, t } from '../src'
import { Email, Phone } from '../src/schemas'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const LoanError = errors({
  ALREADY_BORROWED: [409, 'On loan'],
  LIMIT_REACHED: [409, 'Limit'],
})

const loans = routes('/loans', { errors: LoanError, tag: 'Loans' })
  .get('/', () => [{ id: 1 }], { response: t.Array(t.Object({ id: t.Number() })) })
  .get('/:id', () => ({ id: 1 }), { response: t.Object({ id: t.Number() }) })
  .post('/', ({ body }) => body, {
    body: t.Object({ bookId: t.String(), email: Email(), phone: Phone({ country: 'IN' }) }),
    role: ['admin', 'librarian'] as never,
  })
  .get('/catalog', () => 'x', { public: true })
  .get('/internal', () => 'x', { detail: { hide: true } })
  .post('/zod', ({ body }) => ({ id: 1, at: new Date(0), n: body.n }), {
    body: z.object({ n: z.number() }),
    response: z.object({ id: z.number(), at: z.date(), n: z.number() }),
  })

const app = createApp({ docs: { title: 'Library API', version: '2.1.0' } }).use(loans)
const spec = async (
  a: { handle: (r: Request) => Response | Promise<Response> } = app,
): Promise<Json> => (await a.handle(new Request('http://localhost/docs/json'))).json()

describe('API reference', () => {
  it('serves the interactive reference at docs.path and the document at <path>/json', async () => {
    const ui = await app.handle(new Request('http://localhost/docs'))
    expect(ui.status).toBe(200)
    expect(ui.headers.get('content-type')).toContain('text/html')
    const doc = await spec()
    expect(doc.openapi).toMatch(/^3\.1/)
    expect(doc.info).toMatchObject({ title: 'Library API', version: '2.1.0' })
  })

  it('declares the bearer security scheme and applies it to login-required routes only', async () => {
    const doc = await spec()
    expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' })
    expect(doc.paths['/loans/{id}'].get.security).toEqual([{ bearerAuth: [] }])
    expect(doc.paths['/loans/catalog'].get.security).toEqual([])
  })

  it('lists a prefix root at the path clients call, without the trailing slash', async () => {
    const doc = await spec()
    expect(doc.paths['/loans/']).toBeUndefined()
    expect(Object.keys(doc.paths['/loans']).sort()).toEqual(['get', 'post'])
    expect((await app.handle(new Request('http://localhost/loans'))).status).not.toBe(404)
    // served from the cache the second time, still normalised
    expect(Object.keys((await spec()).paths)).not.toContain('/loans/')
  })

  it('tags every module route', async () => {
    const doc = await spec()
    expect(doc.paths['/loans/{id}'].get.tags).toEqual(['Loans'])
  })

  it('documents the automatic error responses per route', async () => {
    const doc = await spec()
    const codes = (path: string, method: string) =>
      Object.keys(doc.paths[path][method].responses).sort()
    expect(codes('/loans/{id}', 'get')).toEqual(['200', '401', '404', '409', '500'])
    expect(codes('/loans', 'post')).toEqual(['400', '401', '403', '409', '500'])
    expect(codes('/loans/catalog', 'get')).toEqual(['409', '500'])
  })

  it("does not leak one route's error responses into its siblings, even when asked twice", async () => {
    await spec()
    const doc = await spec()
    expect(Object.keys(doc.paths['/loans/catalog'].get.responses).sort()).toEqual(['409', '500'])
    expect(Object.keys(doc.paths['/loans'].get.responses).sort()).toEqual([
      '200',
      '401',
      '409',
      '500',
    ])
  })

  it('shows the exact codes of module errors and the validation error shape', async () => {
    const doc = await spec()
    const conflict =
      doc.paths['/loans/{id}'].get.responses['409'].content['application/json'].schema
    expect(JSON.stringify(conflict)).toContain('ALREADY_BORROWED')
    expect(JSON.stringify(conflict)).toContain('LIMIT_REACHED')
    const invalid = doc.paths['/loans'].post.responses['400'].content['application/json'].schema
    expect(invalid.properties.code.const).toBe('VALIDATION_FAILED')
    expect(invalid.properties.fields.type).toBe('array')
  })

  it('lists the roles a route needs', async () => {
    const doc = await spec()
    expect(doc.paths['/loans'].post['x-roles']).toEqual(['admin', 'librarian'])
    expect(doc.paths['/loans'].post.responses['403'].description).toContain('admin or librarian')
  })

  it('keeps pii markers on schema fields', async () => {
    const doc = await spec()
    const props = doc.paths['/loans'].post.requestBody.content['application/json'].schema.properties
    expect(props.email.pii).toBe(true)
    expect(props.phone.pii).toBe(true)
    expect(props.bookId.pii).toBeUndefined()
  })

  it('hides routes marked detail.hide', async () => {
    const doc = await spec()
    expect(doc.paths['/loans/internal']).toBeUndefined()
  })

  it('does not list the reference routes themselves', async () => {
    const doc = await spec()
    expect(Object.keys(doc.paths).some((p) => p.startsWith('/docs'))).toBe(false)
  })

  it('documents Zod schemas, dates as ISO strings', async () => {
    const doc = await spec()
    const ok = doc.paths['/loans/zod'].post.responses['200'].content['application/json'].schema
    expect(ok.properties.at).toMatchObject({ type: 'string', format: 'date-time' })
  })
})

describe('docs options', () => {
  it('uses docs.path', async () => {
    const a = createApp({ docs: { path: '/reference' } }).use(
      routes('/x', { public: true }).get('/', () => 1),
    )
    expect((await a.handle(new Request('http://localhost/reference'))).status).toBe(200)
    expect((await a.handle(new Request('http://localhost/reference/json'))).status).toBe(200)
    expect((await a.handle(new Request('http://localhost/docs'))).status).toBe(404)
  })

  it('docs.enabled: false serves nothing', async () => {
    const a = createApp({ docs: { enabled: false } })
    expect((await a.handle(new Request('http://localhost/docs'))).status).toBe(404)
    expect((await a.handle(new Request('http://localhost/docs/json'))).status).toBe(404)
  })

  it('is on by default and off in production, unless asked for', async () => {
    const original = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = 'production'
      const off = createApp({ logger: { level: 'silent' } })
      expect((await off.handle(new Request('http://localhost/docs'))).status).toBe(404)
      const on = createApp({ docs: { enabled: true }, logger: { level: 'silent' } })
      expect((await on.handle(new Request('http://localhost/docs'))).status).toBe(200)
      process.env.NODE_ENV = 'development'
      expect(
        (
          await createApp({ logger: { level: 'silent' } }).handle(
            new Request('http://localhost/docs'),
          )
        ).status,
      ).toBe(200)
    } finally {
      if (original === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = original
    }
  })

  it('two apps keep separate documents', async () => {
    const a = createApp({ docs: { title: 'A' } }).use(
      routes('/a', { public: true }).get('/', () => 1),
    )
    const b = createApp({ docs: { title: 'B' } }).use(
      routes('/b', { public: true }).get('/', () => 1),
    )
    const [da, db] = [await spec(a), await spec(b)]
    expect([da.info.title, Object.keys(da.paths)]).toEqual(['A', ['/a']])
    expect([db.info.title, Object.keys(db.paths)]).toEqual(['B', ['/b']])
  })
})

describe('plugin additions (definePlugin openapi)', () => {
  // a plugin that serves a library's own routes behind one catch-all, like an auth library
  const catalog = (calls: { n: number }) =>
    definePlugin({
      name: 'catalog-sync',
      options: t.Object({ prefix: t.String({ default: '/sync' }) }),
      routes: (o) =>
        new Elysia({ prefix: o.prefix }).all('/*', () => 'ok', { detail: { hide: true } }),
      openapi: async (o) => {
        calls.n++
        return {
          paths: {
            [`${o.prefix}/books`]: { post: { tags: ['Sync'], operationId: 'syncBooks' } },
            '/loans': { get: { operationId: 'replaced' }, put: { operationId: 'putLoans' } },
          },
          components: {
            schemas: { SyncedBook: { type: 'object' } },
            securitySchemes: { bearerAuth: { type: 'apiKey' }, syncKey: { type: 'apiKey' } },
          },
          tags: [{ name: 'Sync', description: 'Catalogue sync' }],
        }
      },
    })

  it("adds the plugin's paths, components and tags; what the app has wins", async () => {
    const calls = { n: 0 }
    const a = createApp({ docs: { enabled: true } })
      .use(loans)
      .use(catalog(calls)())
    const doc = await spec(a)
    expect(doc.paths['/sync/*']).toBeUndefined()
    expect(doc.paths['/sync/books'].post).toMatchObject({
      tags: ['Sync'],
      operationId: 'syncBooks',
    })
    // an existing method is kept, a new one on the same path is added
    expect(doc.paths['/loans'].get.operationId).not.toBe('replaced')
    expect(doc.paths['/loans'].put.operationId).toBe('putLoans')
    expect(doc.components.schemas.SyncedBook).toEqual({ type: 'object' })
    expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' })
    expect(doc.components.securitySchemes.syncKey).toEqual({ type: 'apiKey' })
    expect(doc.tags).toEqual([{ name: 'Sync', description: 'Catalogue sync' }])
    await spec(a)
    expect(calls.n).toBe(1)
  })

  it('uses the resolved options', async () => {
    const a = createApp({ docs: { enabled: true } }).use(catalog({ n: 0 })({ prefix: '/feed' }))
    expect(Object.keys((await spec(a)).paths)).toEqual(['/feed/books', '/loans'])
  })

  it('is not called when the docs are off', async () => {
    const calls = { n: 0 }
    const a = createApp({ docs: { enabled: false } }).use(catalog(calls)())
    expect((await a.handle(new Request('http://localhost/docs/json'))).status).toBe(404)
    expect(calls.n).toBe(0)
  })

  it('a plugin whose hook throws is left out; the rest of the reference still loads', async () => {
    const broken = definePlugin({
      name: 'broken-docs',
      openapi: () => {
        throw new Error('no schema')
      },
    })
    const a = createApp({ docs: { enabled: true }, logger: { level: 'silent' } })
      .use(broken())
      .use(loans)
    const res = await a.handle(new Request('http://localhost/docs/json'))
    expect(res.status).toBe(200)
    expect(Object.keys(((await res.json()) as Json).paths)).toContain('/loans/{id}')
  })
})
