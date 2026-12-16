// ADR-114: saga state in a table, per dialect, and a saga step's writes committed with its progress.
import { Database as BunSqlite } from 'bun:sqlite'
import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { createApp, database, defineSaga, t } from 'temenos'
import { testApp } from 'temenos/testing'
import { sagaStoreContract } from 'temenos/testing/contracts'
import { drizzle, sagaTable } from '../src'
import { sagaStore as mysqlSagaStore, sagaTable as mysqlSagaTable } from '../src/mysql/sagas'
import { sagaStore } from '../src/sagas'
import { sagaStore as sqliteSagaStore, sagaTable as sqliteSagaTable } from '../src/sqlite/sagas'
import { db as mysqlDb, pool } from './fixtures/mysql'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('saga table tests skipped: run `docker compose up -d postgres`')
const mysqlReachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
const raw = drizzleClient({ client })
const db = database(raw)

class Rollback extends Error {}
const rollingBack =
  (open: (fn: (tx: unknown) => Promise<void>) => Promise<unknown>) =>
  async (fn: (tx: unknown) => Promise<void>, rollback: boolean) => {
    try {
      await open(async (tx) => {
        await fn(tx)
        if (rollback) throw new Rollback()
      })
    } catch (error) {
      if (!(error instanceof Rollback)) throw error
    }
  }

afterAll(async () => {
  if (reachable) await client`drop table if exists sg_runs, sg_loans`
  await client.close()
  if (mysqlReachable) await pool.query('drop table if exists my_saga_runs')
})

if (reachable) {
  await client`drop table if exists sg_runs`
  await client`create table sg_runs (id text primary key, name text not null, status text not null,
    version integer not null, wake_at timestamptz, data jsonb not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now())`
}
describe.skipIf(!reachable)('Postgres', () => {
  sagaStoreContract('drizzle Postgres', () => ({
    store: sagaStore(raw as never, sagaTable('sg_runs')),
    transaction: rollingBack((fn) => raw.transaction(fn)),
  }))
})

if (mysqlReachable) {
  await pool.query('drop table if exists my_saga_runs')
  await pool.query(`create table my_saga_runs (id varchar(100) primary key, name varchar(255) not null,
    status varchar(16) not null, version int not null, wake_at datetime(3), data json not null,
    created_at datetime(3) not null, updated_at datetime(3) not null)`)
}
describe.skipIf(!mysqlReachable)('MySQL', () => {
  sagaStoreContract('drizzle MySQL', () => ({
    store: mysqlSagaStore(mysqlDb as never, mysqlSagaTable('my_saga_runs')),
    transaction: rollingBack((fn) => (mysqlDb as never as typeof raw).transaction(fn)),
  }))
})

const lite = sqliteClient(new BunSqlite(':memory:'))
lite.run(sql`create table lite_saga_runs (id text primary key, name text not null, status text not null,
  version integer not null, wake_at integer, data text not null, created_at integer not null,
  updated_at integer not null)`)
sagaStoreContract('drizzle SQLite', () => ({
  store: sqliteSagaStore(lite, sqliteSagaTable('lite_saga_runs')),
  // one connection: begin and end the transaction by hand, the handle is the client itself
  transaction: async (fn, rollback) => {
    lite.run(sql`begin`)
    await fn(lite)
    lite.run(rollback ? sql`rollback` : sql`commit`)
  },
}))

describe.skipIf(!reachable)('a saga on Postgres', () => {
  it("commits a step's writes with its progress: a failed try leaves nothing behind", async () => {
    await client`drop table if exists sg_loans`
    await client`create table sg_loans (id text primary key, member_id text not null)`
    let tries = 0
    const saga = defineSaga('open-loan', { input: t.Object({ memberId: t.String() }) }).step(
      'open',
      {
        run: async ({ memberId }, ctx) => {
          tries++
          await db.execute(
            sql`insert into sg_loans (id, member_id) values (${ctx.key}, ${memberId})`,
          )
          if (tries === 1) throw new Error('the first try fails after its write')
          return { loanId: ctx.key }
        },
      },
    )
    const app = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
      .use(drizzle(db, { sagas: sagaTable('sg_runs') }))
      .use(saga)
      .post('/loans', async () => ({ id: await saga.start({ memberId: 'm-1' }) }))
    const test = testApp(app)
    try {
      const { id } = (await (await test.request('/loans', { method: 'POST' })).json()) as {
        id: string
      }
      const store = sagaStore(raw as never, sagaTable('sg_runs'))
      const end = Date.now() + 5000
      while ((await store.get(id))?.status !== 'done' && Date.now() < end) await Bun.sleep(25)
      expect((await store.get(id))?.status).toBe('done')
      expect(tries).toBe(2)
      expect(await client`select id from sg_loans`).toEqual([{ id: `${id}:open` }])
    } finally {
      await test.stop()
    }
  })
})
