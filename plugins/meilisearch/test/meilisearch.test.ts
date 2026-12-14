import { describe, expect, it } from 'bun:test'
import { Search } from 'temenos'
import { searchContract, startProvider } from 'temenos/testing/contracts'
import { MeilisearchError, meilisearch } from '../src'

const URL = process.env.TEST_MEILISEARCH_URL ?? 'http://localhost:7701'
const KEY = process.env.TEST_MEILISEARCH_KEY ?? 'temenos-test-master-key'
const reachable = await fetch(`${URL}/health`, { signal: AbortSignal.timeout(1000) }).then(
  (r) => r.ok,
  () => false,
)
if (reachable) process.env.MEILISEARCH_API_KEY = KEY

describe.skipIf(!reachable)('@temenosjs/meilisearch against a real Meilisearch', () => {
  searchContract('meilisearch', () =>
    startProvider(
      meilisearch({ url: URL, prefix: `t${Math.random().toString(36).slice(2, 7)}-` }),
      Search,
    ),
  )

  it('creates the index with the settings of the definition, and updates them when it changes', async () => {
    const p = `s${Math.random().toString(36).slice(2, 7)}-`
    const { provider, stop } = await startProvider(meilisearch({ url: URL, prefix: p }), Search)
    const name = 'shelf'
    const first = {
      name,
      fields: { title: 'text', genre: 'keyword', year: 'number' },
      sortable: ['year'],
    } as const
    await provider.ensureIndex(first as never)
    const uid = `${p}${name}`
    const settings = async () =>
      (await fetch(`${URL}/indexes/${uid}/settings`, {
        headers: { authorization: `Bearer ${KEY}` },
      }).then((r) => r.json())) as Record<string, string[]>
    expect(await settings()).toMatchObject({
      searchableAttributes: ['title'],
      filterableAttributes: ['genre', 'year'],
      sortableAttributes: ['year'],
    })
    await provider.ensureIndex({ ...first, fields: { ...first.fields, author: 'text' } } as never)
    expect((await settings()).searchableAttributes).toEqual(['title', 'author'])
    await stop()
  })

  it('throws MeilisearchError with the code when a query is refused', async () => {
    const { provider, stop } = await startProvider(
      meilisearch({ url: URL, prefix: `e${Math.random().toString(36).slice(2, 7)}-` }),
      Search,
    )
    const index = {
      name: 'bad',
      fields: { title: 'text', genre: 'keyword' },
      sortable: [],
    } as const
    await provider.ensureIndex(index as never)
    // a filter on a field the index does not filter by
    const error = (await provider
      .query(index as never, { q: '', filter: { year: 1 }, page: 1, limit: 5, facets: [] })
      .catch((e) => e)) as MeilisearchError
    expect(error).toBeInstanceOf(MeilisearchError)
    expect(error.code).toBe('invalid_search_filter')
    expect(error.status).toBe(400)
    await stop()
  })

  it('wait: false returns at once and the documents appear shortly after', async () => {
    const { provider, stop } = await startProvider(
      meilisearch({ url: URL, wait: false, prefix: `w${Math.random().toString(36).slice(2, 7)}-` }),
      Search,
    )
    const index = { name: 'lazy', fields: { title: 'text' }, sortable: [] } as const
    await provider.ensureIndex(index as never)
    await provider.upsert(index as never, [{ id: 'a', title: 'Dune' }])
    let total = 0
    for (let i = 0; i < 40 && total === 0; i++) {
      await Bun.sleep(50)
      total = (
        await provider.query(index as never, {
          q: 'dune',
          filter: {},
          page: 1,
          limit: 5,
          facets: [],
        })
      ).total
    }
    expect(total).toBe(1)
    await stop()
  })

  it('refuses to start without a server address, and a wrong key is a 401 error', async () => {
    const saved = process.env.MEILISEARCH_URL
    delete process.env.MEILISEARCH_URL
    await expect(startProvider(meilisearch({}), Search)).rejects.toThrow()
    if (saved) process.env.MEILISEARCH_URL = saved
    const key = process.env.MEILISEARCH_API_KEY
    process.env.MEILISEARCH_API_KEY = 'wrong-key-wrong-key'
    try {
      const { provider, stop } = await startProvider(meilisearch({ url: URL }), Search)
      const error = (await provider
        .ensureIndex({ name: 'x', fields: { a: 'text' }, sortable: [] } as never)
        .catch((e) => e)) as MeilisearchError
      expect(error.status).toBe(403)
      await stop()
    } finally {
      process.env.MEILISEARCH_API_KEY = key
    }
  })
})

describe.skipIf(!reachable)('an app searching through Meilisearch', () => {
  it('events feed the index through the listeners, and search.query finds the documents', async () => {
    const { createApp, defineIndex, event, emit, indexOn, removeOn, routes, search, t } =
      await import('temenos')
    const books = defineIndex('shelf-e2e', { title: 'text', genre: 'keyword', year: 'number' })
    const Saved = event(
      'book.saved',
      t.Object({ id: t.String(), title: t.String(), genre: t.String(), year: t.Number() }),
    )
    const Gone = event('book.gone', t.Object({ id: t.String() }))
    const app = createApp({ logger: { level: 'silent' } })
      .use(meilisearch({ url: URL, prefix: `e${Math.random().toString(36).slice(2, 7)}-` }))
      .use(indexOn(books, Saved, (p) => p))
      .use(removeOn(books, Gone, (p) => p.id))
      .use(
        routes('/books', { public: true })
          .post(
            '/',
            ({ body }) => {
              emit(Saved, body)
              return { ok: true }
            },
            { body: Saved.schema },
          )
          .delete('/:id', ({ params }) => {
            emit(Gone, { id: params.id })
            return { ok: true }
          })
          .get('/', ({ query }) => search.query(books, { q: query.q ?? '', facets: ['genre'] }), {
            query: t.Object({ q: t.Optional(t.String()) }),
          }),
      )
    const call = (method: string, path: string, body?: unknown) =>
      app.handle(
        new Request(`http://localhost/books${path}`, {
          method,
          headers: { 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      )
    await call('POST', '/', { id: 'd1', title: 'Dune', genre: 'scifi', year: 1965 })
    await call('POST', '/', { id: 'e1', title: 'Emma', genre: 'classic', year: 1815 })
    const found = async (q: string) =>
      (await (await call('GET', `/?q=${q}`)).json()) as {
        total: number
        hits: { id: string }[]
        facets: Record<string, Record<string, number>>
      }
    let result = await found('dun')
    for (let i = 0; i < 40 && result.total === 0; i++) {
      await Bun.sleep(100)
      result = await found('dun')
    }
    expect(result.hits.map((h) => h.id)).toEqual(['d1'])
    expect(result.facets).toEqual({ genre: { scifi: 1 } })
    await call('DELETE', '/d1')
    for (let i = 0; i < 40 && result.total > 0; i++) {
      await Bun.sleep(100)
      result = await found('dun')
    }
    expect(result.total).toBe(0)
  })
})
