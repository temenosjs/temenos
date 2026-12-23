import { describe, expect, it } from 'bun:test'
import {
  createApp,
  defineIndex,
  definePlugin,
  emit,
  event,
  indexOn,
  removeOn,
  routes,
  Search,
  search,
  t,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { memorySearch } from '../src/search'
import { searchContract } from '../src/testing/contracts'

searchContract('memory', () => ({ provider: memorySearch() }))

const quiet = { logger: { level: 'silent' as const } }
const books = defineIndex(
  'books',
  { title: 'text', author: 'text', genre: 'keyword', year: 'number', available: 'boolean' },
  { sortable: ['title'] },
)
const BookSaved = event(
  'book.saved',
  t.Object({ id: t.String(), title: t.String(), genre: t.String() }),
)
const BookRemoved = event('book.removed', t.Object({ id: t.String() }))

describe('defineIndex', () => {
  it('numbers are sortable by themselves; text and keyword fields when asked', () => {
    expect(books.sortable).toEqual(['year', 'title'])
    expect(books.name).toBe('books')
  })

  it('refuses a bad name, no searchable field, id as a field, unknown type and unknown sortable', () => {
    expect(() => defineIndex('Books', { title: 'text' })).toThrow(TemenosConfigError)
    expect(() => defineIndex('b', { year: 'number' })).toThrow(/at least one/)
    expect(() => defineIndex('b', { id: 'text' })).toThrow(/not a usable field/)
    expect(() => defineIndex('b', { title: 'text', year: 'date' as never })).toThrow(/use 'text'/)
    expect(() => defineIndex('b', { title: 'text' }, { sortable: ['nope'] })).toThrow(
      /not declared/,
    )
  })
})

describe('search', () => {
  const app = (...extra: ReturnType<typeof indexOn>[]) => {
    let base = createApp(quiet).use(
      routes('/books', { public: true })
        .post(
          '/save',
          async ({ body }) => {
            emit(BookSaved, body)
            return { ok: true }
          },
          { body: t.Object({ id: t.String(), title: t.String(), genre: t.String() }) },
        )
        .post(
          '/remove',
          ({ body }) => {
            emit(BookRemoved, body)
            return { ok: true }
          },
          { body: t.Object({ id: t.String() }) },
        )
        .get('/find', async ({ query }) => search.query(books, { q: query.q ?? '' }), {
          query: t.Object({ q: t.Optional(t.String()) }),
        })
        .get('/bad', () => search.query(books, { filter: { title: 'Dune' } })),
    )
    for (const plugin of extra) base = base.use(plugin) as never
    return base
  }
  const post = (a: { handle: (r: Request) => Promise<Response> }, path: string, body: unknown) =>
    a.handle(
      new Request(`http://localhost/books${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const find = async (a: { handle: (r: Request) => Promise<Response> }, q: string) =>
    (await (await a.handle(new Request(`http://localhost/books/find?q=${q}`))).json()) as {
      total: number
      hits: { id: string }[]
    }

  it('works with no plugin (in memory) and follows events: indexOn adds, removeOn removes', async () => {
    const a = app(
      indexOn(books, BookSaved, ({ id, title, genre }) => ({
        id,
        title,
        author: 'x',
        genre,
        year: 2000,
        available: true,
      })),
      removeOn(books, BookRemoved, ({ id }) => id),
    )
    await post(a, '/save', { id: 'b1', title: 'Dune', genre: 'scifi' })
    await post(a, '/save', { id: 'b2', title: 'Emma', genre: 'classic' })
    await Bun.sleep(50)
    expect((await find(a, 'dune')).hits.map((h) => h.id)).toEqual(['b1'])
    await post(a, '/remove', { id: 'b1' })
    await Bun.sleep(50)
    expect((await find(a, 'dune')).total).toBe(0)
    expect((await find(a, '')).total).toBe(1)
  })

  it('indexOn skips an event when the mapper answers null', async () => {
    const a = app(
      indexOn(books, BookSaved, ({ id, title, genre }) =>
        genre === 'secret' ? null : { id, title, author: 'x', genre, year: 1, available: true },
      ),
    )
    await post(a, '/save', { id: 'b1', title: 'Hidden', genre: 'secret' })
    await post(a, '/save', { id: 'b2', title: 'Shown', genre: 'open' })
    await Bun.sleep(50)
    expect((await find(a, '')).hits.map((h) => h.id)).toEqual(['b2'])
  })

  it('a provider from a plugin is used, and the index is created once however many calls', async () => {
    const calls: string[] = []
    const memory = memorySearch()
    const plugin = definePlugin({
      name: 'fake-search',
      provides: Search,
      setup: ({ provide }) =>
        provide(Search, {
          ensureIndex: async (i) => {
            calls.push(`ensure ${i.name}`)
            await Bun.sleep(10)
          },
          upsert: (i, d) => memory.upsert(i, d),
          remove: (i, d) => memory.remove(i, d),
          query: (i, r) => memory.query(i, r),
        }),
    })()
    const a = createApp(quiet)
      .use(plugin)
      .use(
        routes('/x', { public: true }).get('/go', async () => {
          await Promise.all([
            search.upsert(books, {
              id: 'a',
              title: 'A',
              author: 'b',
              genre: 'g',
              year: 1,
              available: true,
            }),
            search.upsert(books, {
              id: 'b',
              title: 'B',
              author: 'b',
              genre: 'g',
              year: 2,
              available: true,
            }),
            search.query(books, { q: 'a' }),
          ])
          return (await search.query(books, { sort: '-year', limit: 1, facets: ['genre'] })).hits
        }),
      )
    const res = await a.handle(new Request('http://localhost/x/go'))
    expect(await res.json()).toMatchObject([{ id: 'b' }])
    expect(calls).toEqual(['ensure books'])
  })

  it('checks a query against the index: a text field cannot be filtered, nor an unsorted field sorted', async () => {
    const a = app()
    expect((await a.handle(new Request('http://localhost/books/bad'))).status).toBe(500)
    const run = (query: Parameters<typeof search.query>[1]) =>
      createApp(quiet)
        .use(routes('/x', { public: true }).get('/q', () => search.query(books, query)))
        .handle(new Request('http://localhost/x/q'))
    expect((await run({ sort: 'author' })).status).toBe(500)
    expect((await run({ facets: ['year'] })).status).toBe(500)
    expect((await run({ limit: 500 })).status).toBe(500)
    expect((await run({ filter: { genre: { gte: 1 } } })).status).toBe(500)
    // a value of another shape (what an unchecked request could hold) never reaches the engine's filter
    for (const value of [{ gte: '0 || year:>0' }, { $ne: 1 }, [{ a: 1 }], Number.NaN, null]) {
      expect((await run({ filter: { year: value as never } })).status).toBe(500)
    }
    expect((await run({ filter: { genre: ['a', 'b'], year: { gte: 1, lt: 9 } } })).status).toBe(200)
    expect(
      (await run({ filter: { year: { gte: 1 } }, sort: '-title', facets: ['genre'] })).status,
    ).toBe(200)
  })

  it('remove passes on only ids a document can have', async () => {
    const removed: string[][] = []
    const memory = memorySearch()
    const plugin = definePlugin({
      name: 'fake-search',
      provides: Search,
      setup: ({ provide }) =>
        provide(Search, {
          ensureIndex: async () => {},
          upsert: (i, d) => memory.upsert(i, d),
          remove: async (_i, ids) => void removed.push([...ids]),
          query: (i, r) => memory.query(i, r),
        }),
    })()
    const a = createApp(quiet)
      .use(plugin)
      .use(
        routes('/x', { public: true }).get('/q', async () => {
          await search.remove(books, ['book-1', 'a,b', 'x] || id:!=[y', 'B_2'])
          await search.remove(books, 'a`b')
          return { ok: true }
        }),
      )
    expect((await a.handle(new Request('http://localhost/x/q'))).status).toBe(200)
    expect(removed).toEqual([['book-1', 'B_2']])
  })

  it('upsert needs a string id', async () => {
    const a = createApp(quiet).use(
      routes('/x', { public: true }).get('/q', () => search.upsert(books, { id: 5 } as never)),
    )
    expect((await a.handle(new Request('http://localhost/x/q'))).status).toBe(500)
  })
})
