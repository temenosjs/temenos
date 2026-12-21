import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { testApp } from 'temenos/testing'
import { app, Book, BookCreate, books, client, db, resetTables } from './fixtures/catalogue'
import { TEST_DATABASE_URL } from './fixtures/library'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('catalogue tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client`drop table if exists cat_books`
  await client.close()
})

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Page = any

describe('fromTable()', () => {
  it('describes the table, without the columns omitted', () => {
    const properties = Object.keys((Book as unknown as { properties: object }).properties)
    expect(properties).toContain('title')
    expect(properties).toContain('createdAt')
    expect(properties).not.toContain('deletedAt')
  })

  it('an insert schema drops generated columns and makes defaulted ones optional', () => {
    const schema = BookCreate as unknown as { properties: object; required: string[] }
    expect(Object.keys(schema.properties).sort()).toEqual(['author', 'available', 'title', 'year'])
    expect(schema.required.sort()).toEqual(['author', 'title', 'year'])
  })
})

describe.skipIf(!reachable)('paginate() on Postgres', () => {
  beforeEach(resetTables)
  const t = () => testApp(app).as('lib-1')

  it('pages with meta and a default limit', async () => {
    const res = await t().books.get({ query: { page: 1, limit: 2 } })
    const body = res.data as Page
    expect(body.data).toHaveLength(2)
    expect(body.meta).toEqual({ page: 1, limit: 2, total: 6, totalPages: 3 })

    const second = (await t().books.get({ query: { page: 3, limit: 2 } })).data as Page
    expect(second.meta.page).toBe(3)
    expect(second.data).toHaveLength(2)
  })

  it('maps reused rows the same as Drizzle does (dates included)', async () => {
    // /books reuses its built query and maps the rows itself; /mine has a where of its own, so it
    // is built by Drizzle each time and mapped by Drizzle (ADR-144)
    const reused = (await t().books.get({ query: { filter: { year: 1925 }, sort: 'title' } }))
      .data as Page
    const built = (await t().books.mine.get({ query: { sort: 'title' } })).data as Page
    expect(reused.data.length).toBe(2)
    // /mine has no response schema, so its soft-delete column is still in the rows
    const rows = built.data.map(({ deletedAt, ...row }: Page) => {
      expect(deletedAt).toBeNull()
      return row
    })
    expect(reused).toEqual({ ...built, data: rows })
    expect(reused.data[0].createdAt).toBeInstanceOf(Date)
  })

  it('filters on an allowlisted field', async () => {
    const body = (await t().books.get({ query: { filter: { year: 1925 } } })) as unknown as {
      data: Page
    }
    const page = body.data as Page
    expect(page.meta.total).toBe(2)
    expect(page.data.map((b: Page) => b.title).sort()).toEqual(['Mrs Dalloway', 'The Great Gatsby'])
  })

  it('sorts ascending and descending', async () => {
    const up = (await t().books.get({ query: { sort: 'year' } })).data as Page
    expect(up.data[0].year).toBe(1815)
    const down = (await t().books.get({ query: { sort: '-year' } })).data as Page
    expect(down.data[0].year).toBe(1987)
  })

  it('searches the columns the route allows, in any case', async () => {
    const page = (await t().books.get({ query: { search: 'woolf' } })).data as Page
    expect(page.meta.total).toBe(1)
    expect(page.data[0].title).toBe('Mrs Dalloway')
  })

  it('hides soft-deleted rows without being asked', async () => {
    const [first] = await db.select().from(books)
    await t()
      .books({ id: first?.id as number })
      .delete()
    const page = (await t().books.get({ query: {} })).data as Page
    expect(page.meta.total).toBe(5)
    expect(page.data.map((b: Page) => b.id)).not.toContain(first?.id)
  })

  it('applies the route own where on top of the query', async () => {
    const page = (await t().books.mine.get({ query: {} })).data as Page
    expect(page.meta.total).toBe(2)
    expect(page.data.every((b: Page) => b.year === 1925)).toBe(true)
  })

  it('the response matches paginated(Book): no deletedAt leaks out', async () => {
    const page = (await t().books.get({ query: { limit: 1 } })).data as Page
    expect(page.data[0]).not.toHaveProperty('deletedAt')
    expect(page.data[0]).toHaveProperty('createdAt')
  })

  it('creates a row through the insert schema', async () => {
    const created = await t().books.post({ title: 'Orlando', author: 'Virginia Woolf', year: 1928 })
    expect(created.status).toBe(201)
    const page = (await t().books.get({ query: { search: 'orlando' } })).data as Page
    expect(page.meta.total).toBe(1)
  })
})
