import { describe, expect, it } from 'bun:test'
import { createApp, routes, t } from '../src'
import { listQuery, paginated } from '../src/schemas'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const call = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
) => {
  const r = await app.handle(new Request(`http://localhost${path}`))
  const text = await r.text()
  let body: Json
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: r.status, body }
}

const quiet = { logger: { level: 'silent' } } as const

const Book = t.Object({
  id: t.Integer(),
  title: t.String(),
  year: t.Integer(),
  available: t.Boolean(),
  borrowedAt: t.Optional(t.Date()),
})

const listApp = (query: ReturnType<typeof listQuery>) =>
  createApp(quiet).use(routes('/books', { public: true }).get('/', ({ query: q }) => q, { query }))

describe('listQuery: paging', () => {
  const app = listApp(listQuery(Book))

  it('defaults to page 1 and limit 20', async () => {
    expect((await call(app, '/books')).body).toMatchObject({ page: 1, limit: 20 })
  })

  it('takes page and limit from the query string', async () => {
    expect((await call(app, '/books?page=3&limit=50')).body).toMatchObject({ page: 3, limit: 50 })
  })

  it('refuses a limit above 100 and a page below 1', async () => {
    expect((await call(app, '/books?limit=500')).status).toBe(400)
    expect((await call(app, '/books?page=0')).status).toBe(400)
  })
})

describe('listQuery: filter', () => {
  const app = listApp(listQuery(Book, { filter: ['year', 'available'] }))

  it('reads ?filter[field]= into a nested object, typed from the item schema', async () => {
    const { body } = await call(app, '/books?filter[year]=1925&filter[available]=true')
    expect(body.filter).toEqual({ year: 1925, available: true })
  })

  it('a filter value of the wrong type is a 400 VALIDATION_FAILED', async () => {
    const { status, body } = await call(app, '/books?filter[year]=long-ago')
    expect(status).toBe(400)
    expect(body.code).toBe('VALIDATION_FAILED')
  })

  it('a field that is not allowlisted is dropped, like any unknown input field', async () => {
    const { status, body } = await call(app, '/books?filter[title]=Emma')
    expect(status).toBe(200)
    expect(body.filter).toEqual({})
  })

  it('a bracket key for a field that is not an object is left alone and dropped', async () => {
    const { status, body } = await call(app, '/books?page[evil]=1')
    expect(status).toBe(200)
    expect(body.page).toBe(1)
  })

  it('no filter at all is fine', async () => {
    const { body } = await call(app, '/books')
    expect(body.filter).toBeUndefined()
  })
})

describe('listQuery: sort', () => {
  const app = listApp(listQuery(Book, { sort: ['title', 'year'] }))

  it('accepts an allowlisted field and its descending form', async () => {
    expect((await call(app, '/books?sort=title')).body.sort).toBe('title')
    expect((await call(app, '/books?sort=-year')).body.sort).toBe('-year')
  })

  it('refuses a field that is not allowlisted', async () => {
    expect((await call(app, '/books?sort=id')).status).toBe(400)
    expect((await call(app, '/books?sort=-id')).status).toBe(400)
  })
})

describe('listQuery: search and range', () => {
  const app = listApp(listQuery(Book, { search: ['title'], range: 'borrowedAt' }))

  it('passes the search term through', async () => {
    expect((await call(app, '/books?search=gatsby')).body.search).toBe('gatsby')
  })

  it('refuses an empty search term', async () => {
    expect((await call(app, '/books?search=')).status).toBe(400)
  })

  it('reads ?from= and ?to= as dates', async () => {
    const { body } = await call(app, '/books?from=2026-01-01&to=2026-12-31')
    expect(new Date(body.from).getUTCFullYear()).toBe(2026)
    expect(new Date(body.to).getUTCMonth()).toBe(11)
  })
})

describe('listQuery: documentation', () => {
  it('only the options given add fields', () => {
    const bare = listQuery(Book)
    expect(Object.keys(bare.properties)).toEqual(['page', 'limit'])
    const full = listQuery(Book, {
      filter: ['year'],
      sort: ['title'],
      search: ['title'],
      range: 'borrowedAt',
    })
    expect(Object.keys(full.properties).sort()).toEqual([
      'filter',
      'from',
      'limit',
      'page',
      'search',
      'sort',
      'to',
    ])
  })

  it('a list response pairs with paginated()', async () => {
    const Page = paginated(Book)
    expect(Object.keys(Page.properties)).toEqual(['data', 'meta'])
  })
})
