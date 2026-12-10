import { afterAll, beforeEach, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { testApp } from 'temenos/testing'
import { app, client } from './lists'

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:54329/temenos_test'
const reachable = await new SQL(url)`select 1`.then(
  () => true,
  () => false,
)

beforeEach(async () => {
  if (!reachable) return
  await client`drop table if exists guide_list_books`
  await client`create table guide_list_books (
    id serial primary key, title text not null, author text not null, year integer not null,
    available boolean not null default true,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    deleted_at timestamptz
  )`
  await client`insert into guide_list_books (title, author, year) values
    ('The Great Gatsby', 'F. Scott Fitzgerald', 1925),
    ('Mrs Dalloway', 'Virginia Woolf', 1925),
    ('Emma', 'Jane Austen', 1815)`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_list_books`
  await client.close()
})

// biome-ignore lint/suspicious/noExplicitAny: the guide shows the JSON body
type Page = any

it.skipIf(!reachable)('the list route behaves as the guide says', async () => {
  const t = testApp(app).as('lib-1')

  const all = (await t.books.get({ query: {} })).data as Page
  expect(all.meta).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 })
  expect(all.data[0]).not.toHaveProperty('deletedAt')

  const filtered = (await t.books.get({ query: { filter: { year: 1925 } } })).data as Page
  expect(filtered.meta.total).toBe(2)

  const sorted = (await t.books.get({ query: { sort: '-year' } })).data as Page
  expect(sorted.data[0].year).toBe(1925)

  const found = (await t.books.get({ query: { search: 'woolf' } })).data as Page
  expect(found.data.map((b: Page) => b.title)).toEqual(['Mrs Dalloway'])

  const paged = (await t.books.get({ query: { page: 2, limit: 2 } })).data as Page
  expect(paged.meta).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 })
  expect(paged.data).toHaveLength(1)
})
