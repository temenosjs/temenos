import { describe, expect, it } from 'bun:test'
import { t as elysiaT } from 'elysia'
import { createApp } from '../src/app/create-app'
import { listQuery } from '../src/schemas'
import { t } from '../src/schemas/t'

// ADR-141: Elysia's string-coercing types lose the `default` they carried only for an error
// message, so a route with an `:id` number no longer pays for applying schema defaults.

type Schema = { default?: unknown; anyOf?: Schema[] }
const defaultsIn = (schema: unknown): unknown[] => {
  const found: unknown[] = []
  const walk = (s: Schema) => {
    if ('default' in s) found.push(s.default)
    for (const member of s.anyOf ?? []) walk(member)
  }
  walk(schema as Schema)
  return found
}

const call = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init?: RequestInit,
) => {
  const response = await app.handle(new Request(`http://localhost${path}`, init))
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

describe('filler defaults', () => {
  it('are gone from every string-coercing type, on Temenos t and on Elysia t alike', () => {
    for (const make of [t, elysiaT]) {
      expect(defaultsIn(make.Numeric())).toEqual([])
      expect(defaultsIn(make.Numeric({ minimum: 1 }))).toEqual([])
      expect(defaultsIn(make.Integer())).toEqual([])
      expect(defaultsIn(make.BooleanString())).toEqual([])
      expect(defaultsIn(make.Date())).toEqual([])
      expect(defaultsIn(make.ObjectString({ a: t.String() }))).toEqual([])
      expect(defaultsIn(make.ArrayString(t.String()))).toEqual([])
      expect(defaultsIn(make.ArrayQuery(t.String()))).toEqual([])
    }
  })

  it('keep a default the app gave', () => {
    expect(defaultsIn(t.Numeric({ default: 5 }))).toContain(5)
    expect(defaultsIn(t.Integer({ default: 3 }))).toContain(3)
    expect(defaultsIn(t.BooleanString({ default: true }))).toContain(true)
    expect(defaultsIn(t.Date({ default: '2026-01-01T00:00:00.000Z' })).length).toBeGreaterThan(0)
  })

  it('leave requests as they were: coercion, missing values, given defaults, errors', async () => {
    const app = createApp({ logger: { level: 'silent' } })
      .get('/books/:id', ({ params }) => params, { params: t.Object({ id: t.Numeric() }) })
      .get('/search', ({ query }) => query, {
        query: t.Object({
          page: t.Optional(t.Numeric()),
          year: t.Optional(t.Number()),
          large: t.Optional(t.BooleanString()),
          copies: t.Optional(t.Integer({ default: 3 })),
        }),
      })
      .post('/loans', ({ body }) => body, {
        body: t.Object({ bookId: t.Numeric(), days: t.Optional(t.Integer()) }),
      })

    expect(await call(app, '/books/7')).toEqual({ status: 200, body: { id: 7 } })
    expect((await call(app, '/books/x')).status).toBe(400)
    // nothing given: only the default the app chose appears
    expect(await call(app, '/search')).toEqual({ status: 200, body: { copies: 3 } })
    expect(await call(app, '/search?page=2&year=1965&large=true&copies=1')).toEqual({
      status: 200,
      body: { page: 2, year: 1965, large: true, copies: 1 },
    })
    const missing = await call(app, '/loans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(missing.status).toBe(400)
    expect(missing.body.fields).toEqual([{ path: 'bookId', message: 'Required' }])
    const loan = await call(app, '/loans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"bookId":"4"}',
    })
    expect(loan).toEqual({ status: 201, body: { bookId: 4 } })
  })

  it('listQuery still fills page and limit', async () => {
    const Book = t.Object({ id: t.Integer(), title: t.String(), year: t.Integer() })
    const app = createApp({ logger: { level: 'silent' } }).get('/books', ({ query }) => query, {
      query: listQuery(Book, { filter: ['year'], sort: ['title'] }),
    })
    expect(await call(app, '/books')).toEqual({ status: 200, body: { page: 1, limit: 20 } })
    expect(await call(app, '/books?page=2&filter[year]=1965&sort=-title')).toEqual({
      status: 200,
      body: { page: 2, limit: 20, filter: { year: 1965 }, sort: '-title' },
    })
  })
})
