import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { testApp } from 'temenos/testing'
import { TEST_DATABASE_URL } from './fixtures/library'
import { app, books, client, db, resetTables } from './fixtures/library-resource'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('resource tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client`drop table if exists res_books, res_notes`
  await client.close()
})

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

describe.skipIf(!reachable)('resource() on Postgres', () => {
  beforeEach(resetTables)
  const librarian = () => testApp(app).as('lib-1')
  const other = () => testApp(app).as({ id: 'lib-2', role: 'member' } as never)
  const admin = () => testApp(app).as({ id: 'boss', role: 'admin' } as never)

  describe('the five generated routes', () => {
    it('lists with paging meta', async () => {
      const page = (await librarian().res_books.get({ query: {} })).data as Json
      expect(page.meta).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 })
      expect(page.data).toHaveLength(3)
    })

    it('views one row, and 404s for one that is not there', async () => {
      const [first] = await db.select().from(books)
      const found = await librarian()
        .res_books({ id: first?.id as number })
        .get()
      expect((found.data as Json).title).toBe('The Great Gatsby')
      const missing = await librarian().res_books({ id: 99999 }).get()
      expect(missing.status).toBe(404)
    })

    it('creates with 201 and the table defaults filled in', async () => {
      const made = await librarian().res_books.post({
        title: 'Orlando',
        author: 'Virginia Woolf',
        year: 1928,
      })
      expect(made.status).toBe(201)
      expect(made.data).toMatchObject({ title: 'Orlando', available: true, version: 1 })
      expect((made.data as Json).createdAt).toBeDefined()

      // the owner column is filled from the logged-in user, never sent by the client
      const [stored] = await db.select().from(books).where(eq(books.title, 'Orlando'))
      expect(stored?.ownerId).toBe('lib-1')
    })

    it('updates and raises the version, because the table has version()', async () => {
      const [first] = await db.select().from(books)
      const changed = await librarian()
        .res_books({ id: first?.id as number })
        .patch({ title: 'Gatsby', version: first?.version as number })
      expect(changed.status).toBe(200)
      expect(changed.data).toMatchObject({ title: 'Gatsby', version: 2 })
    })

    it('refuses an edit made from a stale copy, and a PATCH without the version it read', async () => {
      const [first] = await db.select().from(books)
      const id = first?.id as number
      const read = first?.version as number
      // two clients read the same version; the first save wins
      expect(
        (await librarian().res_books({ id }).patch({ title: 'Saved', version: read })).status,
      ).toBe(200)
      const stale = await librarian().res_books({ id }).patch({ title: 'Stale', version: read })
      expect(stale.status).toBe(409)
      expect(stale.error?.value).toMatchObject({ code: 'STALE_VERSION' })
      const [kept] = await db.select().from(books).where(eq(books.id, id))
      expect(kept?.title).toBe('Saved')
      const missing = await librarian().res_books({ id }).patch({ title: 'No version' })
      expect(missing.status).toBe(400)
      expect(missing.error?.value).toMatchObject({ code: 'VALIDATION_FAILED' })
    })

    it('deletes softly, because the table has softDelete()', async () => {
      const [first] = await db.select().from(books)
      const gone = await admin()
        .res_books({ id: first?.id as number })
        .delete()
      expect(gone.status).toBe(204)

      const page = (await librarian().res_books.get({ query: {} })).data as Json
      expect(page.meta.total).toBe(2)
      const rows = await db
        .select()
        .from(books)
        .where(eq(books.id, first?.id as number))
      expect(rows[0]?.deletedAt).toBeInstanceOf(Date)
    })

    it('deletes hard when the table has no softDelete()', async () => {
      const list = (await testApp(app).client.res_notes.get({ query: {} })).data as Json
      const id = list.data[0].id as number
      expect((await admin().res_notes({ id }).delete()).status).toBe(204)
      const after = (await testApp(app).client.res_notes.get({ query: {} })).data as Json
      expect(after.meta.total).toBe(0)
    })
  })

  describe('hide, filter, sort and search', () => {
    it('never sends a hidden column', async () => {
      const page = (await librarian().res_books.get({ query: {} })).data as Json
      expect(page.data[0]).not.toHaveProperty('ownerId')
      expect(page.data[0]).toHaveProperty('title')
      const [first] = await db.select().from(books)
      const one = (
        await librarian()
          .res_books({ id: first?.id as number })
          .get()
      ).data as Json
      expect(one).not.toHaveProperty('ownerId')
    })

    it('filters, sorts and searches only on the allowed columns', async () => {
      const filtered = (await librarian().res_books.get({ query: { filter: { year: 1925 } } }))
        .data as Json
      expect(filtered.meta.total).toBe(2)

      const sorted = (await librarian().res_books.get({ query: { sort: '-year' } })).data as Json
      expect(sorted.data[0].year).toBe(1925)

      const found = (await librarian().res_books.get({ query: { search: 'austen' } })).data as Json
      expect(found.data.map((b: Json) => b.title)).toEqual(['Emma'])
    })

    it('runs a list built once with each request its own values', async () => {
      const list = async (query: Json) => (await librarian().res_books.get({ query })).data as Json
      // the same shape (one filter, one sort) with different values, one after the other
      for (let round = 0; round < 2; round++) {
        const of1925 = await list({ filter: { year: 1925 }, sort: 'title' })
        expect(of1925.data.map((b: Json) => b.title)).toEqual(['Mrs Dalloway', 'The Great Gatsby'])
        const of1815 = await list({ filter: { year: 1815 }, sort: 'title' })
        expect(of1815.data.map((b: Json) => b.title)).toEqual(['Emma'])
        expect((await list({ search: 'woolf' })).data.map((b: Json) => b.title)).toEqual([
          'Mrs Dalloway',
        ])
        expect((await list({ search: 'gatsby' })).data.map((b: Json) => b.title)).toEqual([
          'The Great Gatsby',
        ])
      }
      // and concurrently: no request sees another's values
      const years = [1925, 1815, 1925, 1815, 1900]
      const totals = await Promise.all(
        years.map(async (year) => (await list({ filter: { year } })).meta.total),
      )
      expect(totals).toEqual([2, 1, 2, 1, 0])
    })

    it('tells the total on every page, counting only when the page is full', async () => {
      const meta = async (page: number, limit: number) =>
        ((await librarian().res_books.get({ query: { page, limit, sort: 'title' } })).data as Json)
          .meta
      expect(await meta(1, 2)).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 })
      expect(await meta(2, 2)).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 })
      expect(await meta(3, 1)).toEqual({ page: 3, limit: 1, total: 3, totalPages: 3 })
      expect(await meta(5, 2)).toEqual({ page: 5, limit: 2, total: 3, totalPages: 2 })
      expect(await meta(1, 5)).toEqual({ page: 1, limit: 5, total: 3, totalPages: 1 })
    })
  })

  describe('access', () => {
    it('401 without a login where the operation needs one', async () => {
      expect((await testApp(app).client.res_books.get({ query: {} })).status).toBe(401)
    })

    it('a public operation needs no login', async () => {
      expect((await testApp(app).client.res_notes.get({ query: {} })).status).toBe(200)
    })

    it('403 for the wrong role', async () => {
      const [first] = await db.select().from(books)
      expect(
        (
          await librarian()
            .res_books({ id: first?.id as number })
            .delete()
        ).status,
      ).toBe(403)
      expect(
        (
          await admin()
            .res_books({ id: first?.id as number })
            .delete()
        ).status,
      ).toBe(204)
    })

    it('{ owner } lets the owner update and stops everyone else', async () => {
      const [mine] = await db.select().from(books).where(eq(books.ownerId, 'lib-1'))
      const id = mine?.id as number
      const version = mine?.version as number
      expect((await librarian().res_books({ id }).patch({ title: 'Mine', version })).status).toBe(
        200,
      )
      expect(
        (
          await other()
            .res_books({ id })
            .patch({ title: 'Yours', version: version + 1 })
        ).status,
      ).toBe(403)
    })
  })

  describe('operations and overrides', () => {
    it('only generates the operations asked for', async () => {
      // notes asked for list, view and delete: no create or update route is registered at all
      await testApp(app).client.res_notes.get({ query: {} })
      const paths = (app as unknown as { routes: { method: string; path: string }[] }).routes
        .filter((r) => r.path.startsWith('/res_notes'))
        .map((r) => `${r.method} ${r.path}`)
        .sort()
      expect(paths).toEqual(['DELETE /res_notes/:id', 'GET /res_notes/', 'GET /res_notes/:id'])

      // and nothing is created by trying
      const before = (await testApp(app).client.res_notes.get({ query: {} })).data as Json
      await testApp(app).request('/res_notes/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'nope' }),
        user: { id: 'boss', role: 'admin' } as never,
      })
      const after = (await testApp(app).client.res_notes.get({ query: {} })).data as Json
      expect(after.meta.total).toBe(before.meta.total)
    })

    it('a route declared after the resource replaces the generated one', async () => {
      const [first] = await db.select().from(books)
      const retired = await librarian()
        .res_books({ id: first?.id as number })
        .retire.post()
      expect(retired.status).toBe(201)
      expect((retired.data as Json).retired).toBe('The Great Gatsby')
      const rows = await db
        .select()
        .from(books)
        .where(eq(books.id, first?.id as number))
      expect(rows[0]?.available).toBe(false)
    })
  })
})
