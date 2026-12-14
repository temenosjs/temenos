import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { createApp } from '../src/app/create-app'
import { DateRange, Email, Phone } from '../src/schemas'
import { t } from '../src/schemas/t'

const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

type Handle = { handle: (r: Request) => Response | Promise<Response> }
const call = async (app: Handle, path: string, init?: RequestInit) => {
  const r = await app.handle(new Request(`http://localhost${path}`, init))
  const text = await r.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {}
  // biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
  return { status: r.status, body: body as any, headers: r.headers }
}

describe('trimming', () => {
  const app = createApp()
    .post('/members', ({ body }) => body, {
      body: t.Object({
        name: t.String(),
        address: t.Object({ city: t.String() }),
        tags: t.Array(t.String()),
        age: t.Number(),
        password: t.String({ trim: false }),
        apiKey: t.String({ secret: true }),
        note: t.Optional(t.String()),
        either: t.Union([t.String(), t.Number()]),
      }),
    })
    .get('/search', ({ query }) => query, { query: t.Object({ q: t.String(), page: t.Numeric() }) })
    .get('/books/:id', ({ params }) => params, { params: t.Object({ id: t.Numeric() }) })

  it('trims every string in the body, nested objects and arrays included', async () => {
    const r = await call(
      app,
      '/members',
      json({
        name: '  Ann ',
        address: { city: ' Pune\n' },
        tags: [' a ', 'b  '],
        age: 7,
        password: 'p',
        apiKey: 'k',
        either: ' x ',
      }),
    )
    expect(r.body).toMatchObject({
      name: 'Ann',
      address: { city: 'Pune' },
      tags: ['a', 'b'],
      age: 7,
      either: 'x',
    })
  })

  it('keeps whitespace in fields marked trim: false or secret: true', async () => {
    const r = await call(
      app,
      '/members',
      json({
        name: 'n',
        address: { city: 'c' },
        tags: [],
        age: 1,
        password: '  pass word  ',
        apiKey: ' key ',
        either: 1,
      }),
    )
    expect(r.body.password).toBe('  pass word  ')
    expect(r.body.apiKey).toBe(' key ')
  })

  it('does not invent fields and leaves optional ones alone', async () => {
    const r = await call(
      app,
      '/members',
      json({
        name: 'n',
        address: { city: 'c' },
        tags: [],
        age: 1,
        password: 'p',
        apiKey: 'k',
        either: 1,
      }),
    )
    expect(r.body).not.toHaveProperty('note')
  })

  it('trims query values before they are coerced', async () => {
    const r = await call(app, '/search?q=%20books%20&page=%205%20')
    expect(r.body).toEqual({ q: 'books', page: 5 })
  })

  it('trims route params before they are coerced', async () => {
    const r = await call(app, '/books/%2042%20')
    expect(r.body).toEqual({ id: 42 })
  })

  it('works for routes of a mounted module with a prefix', async () => {
    const loans = new Elysia({ prefix: '/loans' }).post('/', ({ body }) => body, {
      body: t.Object({ note: t.String() }),
    })
    const root = createApp().use(loans)
    const r = await call(root, '/loans', json({ note: '  hello  ' }))
    expect(r.body).toEqual({ note: 'hello' })
  })

  it('does nothing for a route without a body schema', async () => {
    const root = createApp().post('/raw', ({ body }) => ({ got: body ?? null }))
    const r = await call(root, '/raw', json({ a: ' x ' }))
    expect(r.body).toEqual({ got: { a: ' x ' } })
  })

  it('does not touch Zod schemas', async () => {
    const root = createApp().post('/z', ({ body }) => body, { body: z.object({ a: z.string() }) })
    const r = await call(root, '/z', json({ a: ' x ' }))
    expect(r.body).toEqual({ a: ' x ' })
  })
})

describe('Elysia behaviour Temenos relies on (regression guards)', () => {
  const app = createApp()
    .post('/strip', ({ body }) => body, {
      body: t.Object({ a: t.String(), n: t.Object({ x: t.Number() }) }),
    })
    .get('/coerce', ({ query }) => query, {
      query: t.Object({ n: t.Number(), b: t.Boolean(), tags: t.Array(t.String()) }),
    })
    .get('/p/:id', ({ params }) => params, { params: t.Object({ id: t.Number() }) })

  it('strips fields that are not in the schema, nested too', async () => {
    const r = await call(app, '/strip', json({ a: 'x', evil: 1, n: { x: 1, evil: 2 } }))
    expect(r.body).toEqual({ a: 'x', n: { x: 1 } })
  })

  it('coerces query numbers, booleans and repeated params into arrays', async () => {
    expect((await call(app, '/coerce?n=5&b=true&tags=a&tags=b')).body).toEqual({
      n: 5,
      b: true,
      tags: ['a', 'b'],
    })
    expect((await call(app, '/coerce?n=5&b=false&tags=a')).body).toEqual({
      n: 5,
      b: false,
      tags: ['a'],
    })
  })

  it('coerces route params', async () => {
    expect((await call(app, '/p/42')).body).toEqual({ id: 42 })
  })
})

describe('VALIDATION_FAILED', () => {
  const Input = t.Object({
    name: t.String({ minLength: 3 }),
    age: t.Number(),
    tags: t.Array(t.Object({ id: t.Number() })),
    mode: t.Union([t.Literal('a'), t.Literal('b')]),
    email: Email(),
    phone: Phone({ country: 'IN' }),
    count: t.Numeric(),
  })
  const app = createApp()
    .post('/members', ({ body }) => body, { body: Input })
    .get('/loans', ({ query }) => query, { query: t.Object({ page: t.Numeric({ minimum: 1 }) }) })
    .get('/fines', ({ query }) => query, { query: DateRange })
    // @ts-expect-error reason: the handler deliberately breaks its own response schema
    .post('/wrong-response', () => ({ nope: true }), { response: t.Object({ id: t.Number() }) })

  it('answers 400 with the documented body and lists every failing field', async () => {
    const r = await call(
      app,
      '/members',
      json(
        { name: 'x', tags: [{ id: 'z' }], mode: 'c', email: 'nope', phone: '123', count: 'abc' },
        { 'x-request-id': 'req-77' },
      ),
    )
    expect(r.status).toBe(400)
    expect(r.headers.get('content-type')).toContain('application/json')
    expect(r.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Validation failed',
      code: 'VALIDATION_FAILED',
      requestId: 'req-77',
      fields: [
        { path: 'name', message: 'Must be at least 3 characters' },
        { path: 'age', message: 'Required' },
        { path: 'tags.0.id', message: 'Must be a number' },
        { path: 'mode', message: 'Must be one of: a, b' },
        { path: 'email', message: 'Must be a valid email address' },
        { path: 'phone', message: 'Must be a valid phone number' },
        { path: 'count', message: 'Must be a number' },
      ],
    })
  })

  it('reports a missing body on the body itself', async () => {
    const r = await call(app, '/members', { method: 'POST' })
    expect(r.status).toBe(400)
    expect(r.body.fields).toEqual([{ path: 'body', message: 'Request body is required' }])
  })

  it('reports query problems with the query field name', async () => {
    const r = await call(app, '/loans?page=0')
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('VALIDATION_FAILED')
    expect(r.body.fields).toEqual([{ path: 'page', message: 'Must be at least 1' }])
  })

  it('reports cross-field rules from refine() on their own field', async () => {
    const r = await call(app, '/fines?from=2026-02-01&to=2026-01-01')
    expect(r.status).toBe(400)
    expect(r.body.fields).toEqual([{ path: 'to', message: 'to must not be before from' }])
  })

  it('gives every response a request id even without an incoming header', async () => {
    const r = await call(app, '/loans?page=0')
    expect(r.body.requestId).toBe(r.headers.get('x-request-id'))
    expect(r.body.requestId).toMatch(/^[a-z0-9]+$/)
  })

  it('uses the same shape for Zod schemas', async () => {
    const root = createApp().post('/z', ({ body }) => body, {
      body: z.object({ a: z.object({ b: z.number() }), name: z.string().min(3) }),
    })
    const r = await call(root, '/z', json({ a: { b: 'x' }, name: 'ab' }))
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('VALIDATION_FAILED')
    expect(r.body.fields.map((f: { path: string }) => f.path)).toEqual(['a.b', 'name'])
  })

  it('does not turn a bug in a handler (bad response) into a 400 about the client', async () => {
    const r = await call(app, '/wrong-response', { method: 'POST' })
    expect(r.status).not.toBe(400)
    expect(r.body?.code).not.toBe('VALIDATION_FAILED')
  })

  it('leaves valid requests alone', async () => {
    const r = await call(
      app,
      '/members',
      json({
        name: 'Ann',
        age: 7,
        tags: [{ id: 1 }],
        mode: 'a',
        email: ' Ann@X.com ',
        phone: '098765 43210',
        count: '3',
      }),
    )
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ email: 'ann@x.com', phone: '+919876543210', count: 3 })
  })
})

describe('path params over a real connection', () => {
  // Bun's router gives params that Elysia cannot redefine (elysiajs/elysia#2045): every route with
  // a `params` schema answered 500 when served, while app.handle() in tests passed
  it('coerces and validates params of a served route', async () => {
    const app = createApp({ logger: { level: 'silent' } })
      .get('/books/:id', ({ params }) => ({ id: params.id }), {
        public: true,
        params: t.Object({ id: t.Numeric({ minimum: 1 }) }),
      })
      .get('/members/:memberId/loans/:loanId', ({ params }) => params, {
        public: true,
        params: t.Object({ memberId: t.String(), loanId: t.Numeric() }),
      })
      .listen(0)
    try {
      const base = `http://localhost:${app.server?.port}`
      const one = await fetch(`${base}/books/7`)
      expect(one.status).toBe(200)
      expect(await one.json()).toEqual({ id: 7 })
      const two = await fetch(`${base}/members/ann/loans/3`)
      expect(await two.json()).toEqual({ memberId: 'ann', loanId: 3 })
      const bad = await fetch(`${base}/books/0`)
      expect(bad.status).toBe(400)
      expect(((await bad.json()) as { code: string }).code).toBe('VALIDATION_FAILED')
    } finally {
      await app.stop(true)
    }
  })
})
