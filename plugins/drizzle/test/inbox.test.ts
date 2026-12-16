import { Database as BunSqlite } from 'bun:sqlite'
import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import {
  Broker,
  type BrokerMessage,
  createApp,
  database,
  emit,
  event,
  on,
  t,
  transaction,
} from 'temenos'
import { memoryBroker, testApp } from 'temenos/testing'
import { drizzle, inboxTable, outboxTable } from '../src'
import { inboxStore } from '../src/inbox'
import { inboxStore as mysqlInboxStore } from '../src/mysql/inbox'
import { inboxStore as sqliteInboxStore } from '../src/sqlite/inbox'
import { db as mysqlDb, pool } from './fixtures/mysql'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('inbox tests skipped: run `docker compose up -d postgres`')
const mysqlReachable = await pool.query('select 1').then(
  () => true,
  () => false,
)

const db = database(drizzleClient({ client }))
const outbox = outboxTable('ib_outbox')
const inbox = inboxTable('ib_inbox')

// a contracts-package event: versioned, so it crosses services
const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 1 })

afterAll(async () => {
  if (reachable) await client`drop table if exists ib_outbox, ib_inbox, ib_notices`
  await client.close()
  if (mysqlReachable) await pool.query('drop table if exists my_inbox')
})

describe.skipIf(!reachable)('the Postgres inbox, with two services over a broker', () => {
  beforeEach(async () => {
    await client`drop table if exists ib_outbox, ib_inbox, ib_notices`
    await client`create table ib_outbox (
      id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
      created_at timestamptz not null default now(), attempts integer not null default 0,
      next_attempt_at timestamptz not null default now(), locked_until timestamptz,
      delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`
    await client`create table ib_inbox (consumer text not null, id text not null,
      handled_at timestamptz not null default now(), primary key (consumer, id))`
    await client`create table ib_notices (loan_id text not null)`
  })

  function system(failFirst = false) {
    const broker = memoryBroker()
    const loans = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
      .use(drizzle(db, { outbox, inbox }))
      .post('/loans/:id', ({ params, query }) =>
        transaction(async () => {
          emit(LoanOpened, { loanId: params.id })
          if (query.fail) throw new Error('rolled back')
          return 'ok'
        }),
      )
    let failed = false
    const notifications = createApp({
      service: { name: 'notifications' },
      logger: { level: 'silent' },
    })
      .use(drizzle(db, { outbox, inbox }))
      .use(
        on(LoanOpened, async function recordNotice({ loanId }) {
          await db.execute(sql`insert into ib_notices (loan_id) values (${loanId})`)
          if (failFirst && !failed) {
            failed = true
            throw new Error('mail server down')
          }
        }),
      )
      .get('/', () => 'ok')
    const l = testApp(loans, { overrides: [[Broker, broker]] })
    const n = testApp(notifications, { overrides: [[Broker, broker]] })
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        await l.events.flush()
        await broker.settle()
        await n.events.flush()
      }
    }
    return { broker, loans, notifications, l, n, settle }
  }

  it('publishes after commit, nothing on rollback, and handles each message once', async () => {
    const { broker, loans, notifications, l, n, settle } = system()
    await n.client.get()
    await n.events.flush()
    await loans.handle(new Request('http://localhost/loans/l-1', { method: 'POST' }))
    await loans.handle(new Request('http://localhost/loans/l-2?fail=1', { method: 'POST' }))
    await settle()
    expect(broker.published().map((m) => m.payload)).toEqual([{ loanId: 'l-1' }])
    const [sent] = await client`select name, delivered_at from ib_outbox`
    expect(sent.name).toBe('temenos.publish')
    expect(sent.delivered_at).not.toBeNull()
    expect(await client`select loan_id from ib_notices`).toEqual([{ loan_id: 'l-1' }])

    // the same message again (a relay crash outside the broker's de-duplication window)
    const again = memoryBroker()
    const n2 = testApp(notifications, { overrides: [[Broker, again]] })
    await again.publish(broker.published()[0] as never)
    await again.publish(broker.published()[0] as never)
    await broker.publish({ ...(broker.published()[0] as BrokerMessage), id: crypto.randomUUID() })
    await settle()
    expect((await client`select loan_id from ib_notices`).length).toBe(2)
    const records = await client`select consumer from ib_inbox order by handled_at`
    expect(records.map((r: { consumer: string }) => r.consumer)).toEqual([
      'loans.loan-opened:recordNotice',
      'loans.loan-opened:recordNotice',
    ])
    await Promise.all([l.stop(), n.stop(), n2.stop()])
  })

  it('rolls the inbox record back with a listener that fails, so the retry runs it', async () => {
    const { broker, loans, l, n, settle } = system(true)
    await n.client.get()
    await n.events.flush()
    await loans.handle(new Request('http://localhost/loans/l-3', { method: 'POST' }))
    await settle()
    // first try: its insert and its inbox record were rolled back; the second try committed both
    expect(await client`select loan_id from ib_notices`).toEqual([{ loan_id: 'l-3' }])
    expect((await client`select * from ib_inbox`).length).toBe(1)
    expect(await broker.deadLetters.count()).toBe(0)
    await Promise.all([l.stop(), n.stop()])
  })

  it('prunes old records', async () => {
    const store = inboxStore(db, inbox)
    await client`insert into ib_inbox (consumer, id, handled_at) values ('c', 'old', now() - interval '8 days'), ('c', 'new', now())`
    expect(await store.prune(new Date(Date.now() - 7 * 86_400_000))).toBe(1)
    expect(await client`select id from ib_inbox`).toEqual([{ id: 'new' }])
  })
})

describe('the SQLite inbox', () => {
  it('records once per consumer and message, and prunes', async () => {
    const sqlite = new BunSqlite(':memory:')
    sqlite.run(`create table sq_inbox (consumer text not null, id text not null,
      handled_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), primary key (consumer, id))`)
    const store = sqliteInboxStore(sqliteClient(sqlite) as never, inboxTable('sq_inbox') as never)
    expect(await store.record(undefined, 'a', 'm-1')).toBe(true)
    expect(await store.record(undefined, 'a', 'm-1')).toBe(false)
    expect(await store.record(undefined, 'b', 'm-1')).toBe(true)
    expect(await store.prune(new Date(Date.now() + 1000))).toBe(2)
    expect(await store.record(undefined, 'a', 'm-1')).toBe(true)
  })
})

describe.skipIf(!mysqlReachable)('the MySQL inbox', () => {
  it('records once per consumer and message, and prunes', async () => {
    await pool.query('drop table if exists my_inbox')
    await pool.query(`create table my_inbox (consumer varchar(255) not null, id varchar(64) not null,
      handled_at datetime(3) not null default (utc_timestamp(3)), primary key (consumer, id))`)
    const { inboxTable: mysqlInboxTable } = await import('../src/mysql')
    const store = mysqlInboxStore(mysqlDb as never, mysqlInboxTable('my_inbox'))
    expect(await store.record(undefined, 'a', 'm-1')).toBe(true)
    expect(await store.record(undefined, 'a', 'm-1')).toBe(false)
    expect(await store.record(undefined, 'b', 'm-1')).toBe(true)
    expect(await store.prune(new Date(Date.now() + 1000))).toBe(2)
  })
})
