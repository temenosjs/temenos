import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/bun-sql'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { createApp, routes } from '../src'
import { runWithContext } from '../src/context'
import { database } from '../src/database'
import { activeTransaction, withTransaction } from '../src/database/database'
import { databaseReachable, TEST_DATABASE_URL } from './db-support'

const reachable = await databaseReachable()
if (!reachable)
  console.warn('database.test.ts skipped: start Postgres with `docker compose up -d postgres`')

const books = pgTable('db_wrapper_books', {
  id: integer('id').primaryKey(),
  title: text('title').notNull(),
})

describe.skipIf(!reachable)('database() with Drizzle on Postgres', () => {
  const client = new SQL(TEST_DATABASE_URL)
  const raw = drizzle({ client })
  const db = database(raw)

  beforeAll(async () => {
    await client`drop table if exists db_wrapper_books`
    await client`create table db_wrapper_books (id integer primary key, title text not null)`
  })
  afterAll(async () => {
    await client`drop table if exists db_wrapper_books`
    await client.close()
  })

  const titles = async () => (await raw.select().from(books).orderBy(books.id)).map((b) => b.title)

  it('behaves like the client outside a transaction', async () => {
    await db.insert(books).values({ id: 1, title: 'Emma' })
    expect(await db.select().from(books).where(eq(books.id, 1))).toEqual([{ id: 1, title: 'Emma' }])
    expect((await db.execute(sql`select 1 as one`))[0]).toEqual({ one: 1 })
  })

  it('keeps the type of the client', () => {
    const same: typeof raw = db
    expect(same).toBeDefined()
  })

  it('wrapping twice returns the same wrapper', () => {
    expect(database(db)).toBe(db)
  })

  it('uses the open transaction, and a rollback undoes the writes', async () => {
    await expect(
      raw.transaction(async (tx) =>
        runWithContext({ requestId: 'r1' }, () =>
          withTransaction(raw, tx, async () => {
            await db.insert(books).values({ id: 2, title: 'Persuasion' })
            // visible inside the transaction through db
            expect((await db.select().from(books)).length).toBe(2)
            throw new Error('rollback')
          }),
        ),
      ),
    ).rejects.toThrow('rollback')
    expect(await titles()).toEqual(['Emma'])
  })

  it('commits when the transaction succeeds', async () => {
    await raw.transaction(async (tx) =>
      runWithContext({ requestId: 'r2' }, () =>
        withTransaction(raw, tx, () => db.insert(books).values({ id: 3, title: 'Walden' })),
      ),
    )
    expect(await titles()).toEqual(['Emma', 'Walden'])
  })

  it('a nested db.transaction is a savepoint inside the open transaction', async () => {
    await raw.transaction(async (tx) =>
      runWithContext({ requestId: 'r3' }, () =>
        withTransaction(raw, tx, async () => {
          await db.insert(books).values({ id: 4, title: 'Outer' })
          await db
            .transaction(async (inner) => {
              await inner.insert(books).values({ id: 5, title: 'Inner' })
              throw new Error('inner fails')
            })
            .catch(() => undefined)
        }),
      ),
    )
    expect(await titles()).toEqual(['Emma', 'Walden', 'Outer'])
  })

  it("concurrent requests do not see each other's transaction", async () => {
    const seen: string[] = []
    await Promise.all(
      ['a', 'b'].map((name, index) =>
        raw.transaction(async (tx) =>
          runWithContext({ requestId: name }, () =>
            withTransaction(raw, tx, async () => {
              await Bun.sleep(index * 10)
              seen.push(`${name}:${activeTransaction(raw) === tx}`)
            }),
          ),
        ),
      ),
    )
    expect(seen.sort()).toEqual(['a:true', 'b:true'])
  })

  it('a transaction of one database is not used by another', async () => {
    const other = database(drizzle({ client: new SQL(TEST_DATABASE_URL) }))
    await raw.transaction(async (tx) =>
      runWithContext({ requestId: 'r4' }, () =>
        withTransaction(raw, tx, () => {
          expect(activeTransaction(raw)).toBe(tx)
          expect(activeTransaction(other)).toBeUndefined()
        }),
      ),
    )
  })

  it('works inside a route handler through the request context', async () => {
    const app = createApp().use(
      routes('/books', { public: true }).get(
        '/',
        async () => (await db.select().from(books)).length,
        { public: true },
      ),
    )
    const res = await app.handle(new Request('http://localhost/books'))
    expect(await res.json()).toBe(3)
  })
})

describe('database() without a database', () => {
  it('passes plain values and functions through', () => {
    const fake = {
      name: 'x',
      hello(this: { name: string }) {
        return this.name
      },
    }
    const db = database(fake)
    expect(db.name).toBe('x')
    expect(db.hello()).toBe('x')
    expect('hello' in db).toBe(true)
  })
  it('uses the transaction object inside a transaction scope', () => {
    const tx = {
      name: 'tx',
      hello() {
        return this.name
      },
    }
    const fake = {
      name: 'x',
      hello() {
        return this.name
      },
    }
    const db = database(fake)
    runWithContext({ requestId: 'r' }, () =>
      withTransaction(fake, tx, () => expect(db.hello()).toBe('tx')),
    )
    expect(db.hello()).toBe('x')
  })
})
