import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { Auth, createApp, definePlugin } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle } from '../src'
import { resource } from '../src/resource'
import { TEST_DATABASE_URL } from './fixtures/library'
import { app, client, db, loans, resetLoans } from './fixtures/library-access'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('access tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client`drop table if exists acc_loans`
  await client.close()
})

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

const as = (id: string, role = 'member') => testApp(app).as({ id, role } as never)
const raw = (id: string, path: string, init: RequestInit = {}) =>
  testApp(app).request(path, { ...init, user: { id, role: 'member' } as never })
const idOf = async (title: string) =>
  (await client`select id from acc_loans where title = ${title}`)[0].id as number

describe.skipIf(!reachable)('resource() access rules', () => {
  beforeEach(resetLoans)

  describe('{ owner } on a list', () => {
    it('shows each member only their own rows, and counts only those', async () => {
      const page = (await as('ann').acc_loans.get({ query: {} })).data as Json
      expect(page.data.map((l: Json) => l.title).sort()).toEqual(['Emma', 'Persuasion'])
      expect(page.meta.total).toBe(2)
      const bobs = (await as('bob').acc_loans.get({ query: {} })).data as Json
      expect(bobs.data.map((l: Json) => l.title)).toEqual(['Ulysses'])
    })

    it('cannot be widened with a filter or a search', async () => {
      const searched = await raw('bob', '/acc_loans/?search=Emma')
      expect(((await searched.json()) as Json).meta.total).toBe(0)
      const filtered = await raw('bob', '/acc_loans/?filter[memberId]=ann')
      expect(((await filtered.json()) as Json).meta.total).toBe(0)
    })
  })

  describe('{ owner } on one row', () => {
    it("403 for someone else's row, 200 for their own", async () => {
      const emma = await idOf('Emma')
      expect((await as('ann').acc_loans({ id: emma }).get()).status).toBe(200)
      const denied = await as('bob').acc_loans({ id: emma }).get()
      expect(denied.status).toBe(403)
      expect(((denied.error?.value ?? {}) as Json).code).toBe('FORBIDDEN')
    })

    it('a row that is not there is 404, not 403', async () => {
      expect((await as('bob').acc_loans({ id: 9999 }).get()).status).toBe(404)
    })

    it('create fills the owner from the login, ignoring any the client sends', async () => {
      const res = await raw('bob', '/acc_loans/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Dubliners', memberId: 'ann' }),
      })
      expect(res.status).toBe(201)
      expect(((await res.json()) as Json).memberId).toBe('bob')
    })
  })

  describe('a function rule', () => {
    it('lets the owner change an open loan', async () => {
      const id = await idOf('Emma')
      expect((await as('ann').acc_loans({ id }).patch({ title: 'Emma 2' })).status).toBe(200)
    })

    it('stops the owner once the row says so', async () => {
      const id = await idOf('Persuasion') // closed
      expect((await as('ann').acc_loans({ id }).patch({ title: 'x' })).status).toBe(403)
    })

    it('lets another user through when the function says so (a librarian)', async () => {
      const id = await idOf('Ulysses')
      expect((await as('lou', 'librarian').acc_loans({ id }).patch({ days: 21 })).status).toBe(200)
      expect((await as('ann').acc_loans({ id }).patch({ days: 21 })).status).toBe(403)
    })

    it('changes nothing in the database when it says no', async () => {
      const id = await idOf('Ulysses')
      await as('ann').acc_loans({ id }).patch({ title: 'Stolen' })
      const [row] = await client`select title from acc_loans where id = ${id}`
      expect(row.title).toBe('Ulysses')
    })

    it('is checked against the row, before the delete or update runs', async () => {
      const seen: Json[] = []
      const spy = createApp()
        .use(drizzle(db))
        .use(
          resource(loans, {
            access: {
              view: (_user, row) => {
                seen.push(row)
                return true
              },
            },
          }),
        )
      const id = await idOf('Emma')
      await testApp(spy)
        .as({ id: 'x' } as never)
        .acc_loans({ id })
        .get()
      expect(seen).toHaveLength(1)
      expect(seen[0].title).toBe('Emma')
    })
  })

  describe('roles', () => {
    it('a list of roles lets any of them in', async () => {
      const id = await idOf('Ulysses')
      expect((await as('lou', 'member').acc_loans({ id }).delete()).status).toBe(403)
      expect((await as('lou', 'librarian').acc_loans({ id }).delete()).status).toBe(204)
      const id2 = await idOf('Emma')
      expect((await as('boss', 'admin').acc_loans({ id: id2 }).delete()).status).toBe(204)
    })

    it('401 without a login, before any row is read', async () => {
      const id = await idOf('Emma')
      expect((await testApp(app).client.acc_loans({ id }).get()).status).toBe(401)
      expect((await testApp(app).client.acc_loans({ id }).delete()).status).toBe(401)
    })

    it("asks the auth provider's roles(), not only the user's role field", async () => {
      const auth = definePlugin({
        name: 'fake-auth',
        provides: Auth,
        setup: ({ provide }) =>
          provide(Auth, {
            getSession: (request) =>
              request.headers.has('x-user') ? { user: { id: 'u' } as never } : null,
            roles: () => ['admin'],
          }),
      })()
      const withRoles = createApp()
        .use(auth)
        .use(drizzle(db))
        .use(resource(loans, { access: { delete: 'admin' } }))
      const id = await idOf('Emma')
      const res = await withRoles.handle(
        new Request(`http://localhost/acc_loans/${id}`, {
          method: 'DELETE',
          headers: { 'x-user': 'u' },
        }),
      )
      expect(res.status).toBe(204)
    })
  })

  describe('rules that cannot work are refused at startup', () => {
    it('a function on list', () => {
      expect(() => resource(loans, { access: { list: () => true } })).toThrow(
        /cannot be a function/,
      )
    })

    it('an owner column the table does not have', () => {
      expect(() => resource(loans, { access: { list: { owner: 'nope' } } })).toThrow(
        /names a column the table does not have/,
      )
    })
  })
})
