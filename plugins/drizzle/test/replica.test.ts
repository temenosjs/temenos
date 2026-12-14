// Two real databases stand in for a primary and its replica: the rows differ, so the answer says which one served it.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { desc, eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { createApp, database, routes, t, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle } from '../src'

const SERVER =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const REPLICA_DB = 'temenos_replica_test'
const replicaUrl = SERVER.replace(/\/[^/?]+(\?|$)/, `/${REPLICA_DB}$1`)

const admin = new SQL(SERVER)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('replica tests skipped: run `docker compose up -d postgres`')

const books = pgTable('rp_books', {
  id: integer('id').primaryKey(),
  title: text('title').notNull(),
})
const primarySql = new SQL(SERVER)
const replicaSql = new SQL(replicaUrl)
const primary = drizzleClient({ client: primarySql })
const replica = drizzleClient({ client: replicaSql })
const db = database(primary, { replica })

const bookRoutes = routes('/books')
  .get(
    '/',
    async () => (await db.select().from(books).orderBy(desc(books.id))).map((b) => b.title),
    {
      public: true,
    },
  )
  .post(
    '/',
    async ({ body }) => {
      await db.insert(books).values({ id: body.id, title: body.title })
      // read-your-writes: this read must come from the primary
      const [row] = await db.select().from(books).where(eq(books.id, body.id))
      return row?.title ?? 'missing'
    },
    { body: t.Object({ id: t.Number(), title: t.String() }), public: true },
  )
  .post(
    '/tx',
    () =>
      transaction(async () => {
        await db.insert(books).values({ id: 50, title: 'in-tx' })
        return (await db.select().from(books).where(eq(books.id, 50))).length
      }),
    { public: true },
  )
  .get(
    '/after-tx',
    async () => {
      await transaction(async () => {})
      return (await db.select().from(books).orderBy(books.id)).map((b) => b.title)
    },
    { public: true },
  )

beforeAll(async () => {
  if (!reachable) return
  await admin.unsafe(`drop database if exists ${REPLICA_DB} with (force)`)
  await admin.unsafe(`create database ${REPLICA_DB}`)
  for (const client of [primarySql, replicaSql]) {
    await client`create table if not exists rp_books (id integer primary key, title text not null)`
  }
  await primarySql`delete from rp_books`
  await primarySql`insert into rp_books values (1, 'from-primary')`
  await replicaSql`insert into rp_books values (1, 'from-replica')`
})
afterAll(async () => {
  await primarySql.unsafe('drop table if exists rp_books')
  await primarySql.close()
  await replicaSql.close()
  await admin.unsafe(`drop database if exists ${REPLICA_DB} with (force)`)
  await admin.close()
})

describe.skipIf(!reachable)('database(primary, { replica }) with Drizzle', () => {
  const app = () => createApp().use(drizzle(db)).use(bookRoutes)

  it('a read-only request is served by the replica', async () => {
    const res = await testApp(app()).as('u1').books.get()
    expect(res.data).toEqual(['from-replica'])
  })

  it('a request that writes reads its own write from the primary', async () => {
    const res = await testApp(app()).as('u1').books.post({ id: 2, title: 'new' })
    expect(res.data).toBe('new')
    // the replica never saw the write
    expect(
      (await replicaSql`select title from rp_books order by id`).map(
        (r: { title: string }) => r.title,
      ),
    ).toEqual(['from-replica'])
  })

  it('a transaction runs on the primary, and the next read of that request does too', async () => {
    const res = await testApp(app()).as('u1').books.tx.post()
    expect(res.data).toBe(1)
    const after = await testApp(app()).as('u1').books['after-tx'].get()
    expect(after.data).toEqual(['from-primary', 'new', 'in-tx'])
  })

  it('the next request starts on the replica again', async () => {
    expect((await testApp(app()).as('u1').books.get()).data).toEqual(['from-replica'])
  })
})
