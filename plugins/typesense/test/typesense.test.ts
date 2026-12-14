import { describe, expect, it } from 'bun:test'
import { Search } from 'temenos'
import { searchContract, startProvider } from 'temenos/testing/contracts'
import { TypesenseError, typesense } from '../src'

const URL = process.env.TEST_TYPESENSE_URL ?? 'http://localhost:8109'
const KEY = process.env.TEST_TYPESENSE_KEY ?? 'temenos-test-key'
const reachable = await fetch(`${URL}/health`, { signal: AbortSignal.timeout(1000) }).then(
  (r) => r.ok,
  () => false,
)
if (reachable) process.env.TYPESENSE_API_KEY = KEY
const prefix = () => `t${Math.random().toString(36).slice(2, 7)}-`

describe.skipIf(!reachable)('@temenosjs/typesense against a real Typesense', () => {
  searchContract('typesense', () =>
    startProvider(typesense({ url: URL, prefix: prefix() }), Search),
  )

  it('creates the collection from the definition, and adds a new field on the next ensure', async () => {
    const p = prefix()
    const { provider, stop } = await startProvider(typesense({ url: URL, prefix: p }), Search)
    const first = {
      name: 'shelf',
      fields: { title: 'text', genre: 'keyword', year: 'number', ok: 'boolean' },
      sortable: ['year', 'title'],
    } as const
    await provider.ensureIndex(first as never)
    const schema = async () =>
      (await fetch(`${URL}/collections/${p}shelf`, {
        headers: { 'x-typesense-api-key': KEY },
      }).then((r) => r.json())) as {
        fields: { name: string; type: string; facet: boolean; sort: boolean; optional: boolean }[]
      }
    const byName = (s: Awaited<ReturnType<typeof schema>>) =>
      Object.fromEntries(s.fields.map((f) => [f.name, f]))
    expect(byName(await schema())).toMatchObject({
      title: { type: 'string', sort: true, optional: true },
      genre: { type: 'string', facet: true },
      year: { type: 'float', sort: true },
      ok: { type: 'bool' },
    })
    await provider.ensureIndex({ ...first, fields: { ...first.fields, author: 'text' } } as never)
    expect(Object.keys(byName(await schema()))).toContain('author')
    await stop()
  })

  it('finds values with commas, spaces and operators in them as exact filters', async () => {
    const { provider, stop } = await startProvider(
      typesense({ url: URL, prefix: prefix() }),
      Search,
    )
    const index = { name: 'odd', fields: { title: 'text', tag: 'keyword' }, sortable: [] } as const
    await provider.ensureIndex(index as never)
    await provider.upsert(index as never, [
      { id: 'a', title: 'One', tag: 'sci-fi, hard' },
      { id: 'b', title: 'Two', tag: 'a && b' },
      { id: 'c', title: 'Three', tag: 'plain' },
    ])
    const ask = (filter: Record<string, string | string[]>) =>
      provider
        .query(index as never, { q: '', filter, page: 1, limit: 10, facets: [] })
        .then((r) => r.hits.map((h) => (h as { id: string }).id).sort())
    expect(await ask({ tag: 'sci-fi, hard' })).toEqual(['a'])
    expect(await ask({ tag: 'a && b' })).toEqual(['b'])
    expect(await ask({ tag: ['sci-fi, hard', 'plain'] })).toEqual(['a', 'c'])
    await stop()
  })

  it('throws TypesenseError with the status when a request is refused, and when a document is bad', async () => {
    const { provider, stop } = await startProvider(
      typesense({ url: URL, prefix: prefix() }),
      Search,
    )
    const index = {
      name: 'strict',
      fields: { title: 'text', year: 'number' },
      sortable: [],
    } as const
    await provider.ensureIndex(index as never)
    const sorted = (await provider
      .query(index as never, {
        q: '',
        filter: {},
        sort: { field: 'title', desc: false },
        page: 1,
        limit: 5,
        facets: [],
      })
      .catch((e) => e)) as TypesenseError
    expect(sorted).toBeInstanceOf(TypesenseError)
    expect(sorted.status).toBeGreaterThanOrEqual(400)
    const bad = (await provider
      .upsert(index as never, [{ id: 'x', title: 'T', year: 'not a number' }])
      .catch((e) => e)) as TypesenseError
    expect(bad).toBeInstanceOf(TypesenseError)
    expect(bad.message).toContain('year')
    await stop()
  })

  it('refuses to start without a server address, and a wrong key is a 401', async () => {
    const saved = process.env.TYPESENSE_URL
    delete process.env.TYPESENSE_URL
    await expect(startProvider(typesense({}), Search)).rejects.toThrow()
    if (saved) process.env.TYPESENSE_URL = saved
    const key = process.env.TYPESENSE_API_KEY
    process.env.TYPESENSE_API_KEY = 'wrong'
    try {
      const { provider, stop } = await startProvider(typesense({ url: URL }), Search)
      const error = (await provider
        .ensureIndex({ name: 'x', fields: { a: 'text' }, sortable: [] } as never)
        .catch((e) => e)) as TypesenseError
      expect(error.status).toBe(401)
      await stop()
    } finally {
      process.env.TYPESENSE_API_KEY = key
    }
  })
})
