import { afterAll, beforeEach, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { testApp } from 'temenos/testing'
import { app, client } from './resource'

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const reachable = await new SQL(url)`select 1`.then(
  () => true,
  () => false,
)

beforeEach(async () => {
  if (!reachable) return
  await client`drop table if exists guide_res_books`
  await client`create table guide_res_books (
    id serial primary key, title text not null, author text not null, year integer not null,
    available boolean not null default true, owner_id text not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    deleted_at timestamptz, version integer not null default 1
  )`
  await client`insert into guide_res_books (title, author, year, owner_id) values
    ('The Great Gatsby', 'F. Scott Fitzgerald', 1925, 'member-1'),
    ('Emma', 'Jane Austen', 1815, 'member-2')`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_res_books`
  await client.close()
})

// biome-ignore lint/suspicious/noExplicitAny: the guide shows the JSON bodies
type Json = any

it.skipIf(!reachable)('the generated routes behave as the guide says', async () => {
  const member = testApp(app).as('member-1')

  const page = (await member.guide_res_books.get({ query: {} })).data as Json
  expect(page.meta.total).toBe(2)
  expect(page.data[0]).not.toHaveProperty('ownerId') // hidden

  const made = await member.guide_res_books.post({
    title: 'Orlando',
    author: 'Virginia Woolf',
    year: 1928,
  })
  expect(made.status).toBe(201)
  expect((made.data as Json).version).toBe(1)

  // only the owner may update
  const mine = (made.data as Json).id as number
  expect(
    (await member.guide_res_books({ id: mine }).patch({ title: 'Orlando (1928)', version: 1 }))
      .status,
  ).toBe(200)
  // an edit made from the copy read before that change is refused
  const stale = await member.guide_res_books({ id: mine }).patch({ title: 'Orlando', version: 1 })
  expect(stale.error?.value).toMatchObject({ code: 'STALE_VERSION' })
  const stranger = testApp(app).as('member-2')
  expect(
    (await stranger.guide_res_books({ id: mine }).patch({ title: 'Mine now', version: 2 })).status,
  ).toBe(403)

  // delete is admin-only, and soft because the table has softDelete()
  expect((await member.guide_res_books({ id: mine }).delete()).status).toBe(403)
  const admin = testApp(app).as({ id: 'boss', role: 'admin' } as never)
  expect((await admin.guide_res_books({ id: mine }).delete()).status).toBe(204)
  const after = (await member.guide_res_books.get({ query: {} })).data as Json
  expect(after.meta.total).toBe(2)

  // nobody is logged in
  expect((await testApp(app).client.guide_res_books.get({ query: {} })).status).toBe(401)
})
