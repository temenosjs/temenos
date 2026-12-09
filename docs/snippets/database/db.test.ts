import { afterAll, beforeAll, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { books, client, db } from './db'

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:54329/temenos_test'
const reachable = await new SQL(url)`select 1`.then(
  () => true,
  () => false,
)

beforeAll(async () => {
  if (!reachable) return
  await client`drop table if exists guide_books`
  await client`create table guide_books (id integer primary key, title text not null)`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_books`
  await client.close()
})

it.skipIf(!reachable)('db works like the Drizzle client', async () => {
  await db.insert(books).values({ id: 1, title: 'Emma' })
  expect(await db.select().from(books)).toEqual([{ id: 1, title: 'Emma' }])
})
