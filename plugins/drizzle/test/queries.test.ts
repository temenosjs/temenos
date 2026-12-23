// ADR-191: slow and repeated queries, over the real drivers.
import { Database as Sqlite } from 'bun:sqlite'
import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as bunSql } from 'drizzle-orm/bun-sql'
import { drizzle as bunSqlite } from 'drizzle-orm/bun-sqlite'
import { drizzle as mysql2 } from 'drizzle-orm/mysql2'
import { drizzle as nodePg } from 'drizzle-orm/node-postgres'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js'
import { integer as liteInteger, sqliteTable } from 'drizzle-orm/sqlite-core'
import { createPool } from 'mysql2/promise'
import { Pool } from 'pg'
import postgres from 'postgres'
import { database, transaction } from 'temenos'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { drizzle } from '../src'
import { drizzle as mysqlPlugin } from '../src/mysql'
import { drizzle as sqlitePlugin } from '../src/sqlite'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const MYSQL_URL =
  process.env.TEST_MYSQL_URL ?? 'mysql://temenos:temenos@127.0.0.1:13069/temenos_test'
const members = pgTable('watch_members', { id: integer().primaryKey(), email: text() })

const admin = new SQL(URL)
const reachable =
  await admin`create table if not exists watch_members (id int primary key, email text)`.then(
    () => true,
    () => false,
  )
const mysqlPool = createPool({ uri: MYSQL_URL, allowPublicKeyRetrieval: true } as never)
const mysqlReachable = await mysqlPool.query('select 1').then(
  () => true,
  () => false,
)
if (!reachable || !mysqlReachable)
  console.warn('query watch tests skipped: run `docker compose up -d postgres mysql`')
const closing: Array<() => Promise<unknown>> = [
  async () => {
    if (reachable) await admin`drop table if exists watch_members`
    await admin.close()
  },
  () => mysqlPool.end(),
]
afterAll(async () => {
  for (const close of closing.reverse()) await close().catch(() => {})
})

describe.skipIf(!reachable)('@temenosjs/drizzle: queries on Postgres', () => {
  const drivers: Array<[string, () => object]> = [
    [
      'bun-sql',
      () => {
        const client = new SQL({ url: URL, max: 2 })
        closing.push(() => client.close())
        return bunSql({ client })
      },
    ],
    [
      'node-postgres',
      () => {
        const client = new Pool({ connectionString: URL, max: 2 })
        closing.push(() => client.end())
        return nodePg({ client })
      },
    ],
    [
      'postgres.js',
      () => {
        const client = postgres(URL, { max: 2 })
        closing.push(() => client.end())
        return postgresJs({ client })
      },
    ],
  ]
  for (const [name, make] of drivers) {
    it(`${name}: counts each query once, in and out of transaction()`, async () => {
      const db = database(make()) as ReturnType<typeof bunSql>
      const seen = await watchQueries(drizzle(db as never), async () => {
        await db.select().from(members)
        await transaction(async () => {
          await times(6, (id) => db.select().from(members).where(sql`id = ${id}`))
        })
        await db.execute(sql`select pg_sleep(0.15), 'ann@example.com'`)
      })
      // Drizzle sends node-postgres' BEGIN and COMMIT as queries of its own
      expect(seen.count).toBe(name === 'node-postgres' ? 10 : 8)
      expect(seen.slow).toMatchObject([
        { query: 'select pg_sleep(?), ?', requestId: expect.any(String) },
      ])
      expect(seen.repeated).toMatchObject([
        { times: 6, query: 'select "id", "email" from "watch_members" where id = ?' },
      ])
    })
  }

  it('a query that fails is counted, and its error is untouched', async () => {
    const client = new SQL({ url: URL, max: 1 })
    closing.push(() => client.close())
    const db = database(bunSql({ client }))
    let error: unknown
    const seen = await watchQueries(drizzle(db as never), async () => {
      error = await db.execute(sql`select * from no_such_table`).catch((e) => e)
    })
    expect(seen.count).toBe(1)
    expect(String((error as Error).cause)).toContain('no_such_table')
  })
})

it.skipIf(!mysqlReachable)('@temenosjs/drizzle: queries on MySQL', async () => {
  const db = database(mysql2({ client: mysqlPool }))
  const seen = await watchQueries(mysqlPlugin(db as never), async () => {
    await times(5, (n) => db.execute(sql`select ${n}`))
    await db.execute(sql`select sleep(0.15)`)
  })
  expect(seen.count).toBe(6)
  expect(seen.slow).toMatchObject([{ query: 'select sleep(?)' }])
  expect(seen.repeated).toMatchObject([{ times: 5, query: 'select ?' }])
})

it('@temenosjs/drizzle: queries on SQLite', async () => {
  const books = sqliteTable('books', { id: liteInteger().primaryKey() })
  const client = new Sqlite(':memory:')
  client.run('create table books (id integer primary key)')
  const db = database(bunSqlite({ client }))
  const seen = await watchQueries(sqlitePlugin(db as never), async () => {
    await db.insert(books).values({ id: 1 })
    await times(5, (id) => db.select().from(books).where(sql`id = ${id}`))
    db.select().from(books).get()
  })
  // one more: the plugin turns foreign keys on when the first request starts it
  expect(seen.count).toBe(8)
  expect(seen.repeated).toMatchObject([
    { times: 5, query: 'select "id" from "books" where id = ?' },
  ])
})
