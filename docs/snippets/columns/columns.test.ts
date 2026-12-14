import { afterAll, beforeEach, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { testApp } from 'temenos/testing'
import { app, bookService, books, client, db, members } from './columns'

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const reachable = await new SQL(url)`select 1`.then(
  () => true,
  () => false,
)

beforeEach(async () => {
  if (!reachable) return
  await client`drop table if exists guide_col_books, guide_col_members, guide_librarians`
  await client`create table guide_librarians (id text primary key, name text not null)`
  await client`create table guide_col_books (
    id serial primary key, title text not null, fine bigint,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    deleted_at timestamptz, version integer not null default 1,
    created_by text references guide_librarians(id), updated_by text references guide_librarians(id)
  )`
  await client`create table guide_col_members (id serial primary key, name text not null, phone text)`
  await client`insert into guide_librarians (id, name) values ('lib-1', 'Asha')`
})
afterAll(async () => {
  if (reachable) {
    await client`drop table if exists guide_col_books, guide_col_members, guide_librarians`
  }
  await client.close()
})

it.skipIf(!reachable)('the helpers behave as the guide says', async () => {
  const [book] = await db.insert(books).values({ title: 'Emma', fine: 1250 }).returning()
  expect(book).toMatchObject({ version: 1, fine: 1250, deletedAt: null, createdBy: null })

  const t = testApp(app).as('lib-1')
  const renamed = await t.books({ id: book?.id as number }).patch({
    title: 'Emma (2nd ed.)',
    version: 1,
  })
  expect(renamed.data).toMatchObject({ version: 2, updatedBy: 'lib-1' })

  // the same version again: someone else got there first
  const late = await t.books({ id: book?.id as number }).patch({ title: 'Emma (3rd)', version: 1 })
  expect(late.status).toBe(409)
  expect(late.error?.value).toMatchObject({ code: 'STALE_VERSION' })

  // soft delete hides the row from notDeleted() queries, but the row is still there
  await t.books({ id: book?.id as number }).delete()
  expect(await bookService.listAvailable()).toHaveLength(0)
  expect(await db.select().from(books)).toHaveLength(1)

  // encrypted columns are plain in code, ciphertext in the database
  await db.insert(members).values({ name: 'Ann', phone: '+919876543210' })
  const [read] = await db.select().from(members)
  expect(read?.phone).toBe('+919876543210')
  const [stored] = await client`select phone from guide_col_members`
  expect(stored.phone).not.toContain('9876543210')
})
