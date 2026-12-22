// The same checks for every store: in memory, Postgres, MySQL and SQLite.
import { Database as BunSqlite } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as pgClient } from 'drizzle-orm/bun-sql'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { drizzle as mysqlClient } from 'drizzle-orm/mysql2'
import { createPool } from 'mysql2/promise'
import { memoryWebhookStore, type StoredEndpoint, type WebhookStore } from '../src'
import * as pg from '../src/drizzle'
import * as mysql from '../src/drizzle/mysql'
import * as sqlite from '../src/drizzle/sqlite'
import { newDelivery } from '../src/engine'

const PG_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const MYSQL_URL =
  process.env.TEST_MYSQL_URL ?? 'mysql://temenos:temenos@127.0.0.1:13069/temenos_test'
const pgSql = new SQL(PG_URL)
const pool = createPool({ uri: MYSQL_URL, allowPublicKeyRetrieval: true })
const works = (query: PromiseLike<unknown>) =>
  Promise.resolve(query).then(
    () => true,
    () => false,
  )
const pgReachable = await works(pgSql`select 1`)
const mysqlReachable = await works(pool.query('select 1'))
if (!pgReachable) console.warn('webhook store tests skipped: run `docker compose up -d postgres`')
if (!mysqlReachable) console.warn('webhook store tests skipped: run `docker compose up -d mysql`')

const at = (iso: string) => new Date(iso)
const T0 = at('2026-01-01T10:00:00.123Z')

const endpoint = (id: string, more: Partial<StoredEndpoint> = {}): StoredEndpoint => ({
  id,
  owner: 'acme',
  url: 'https://example.com/hooks',
  description: null,
  events: ['loan.created'],
  secret: 'v2:x',
  previousSecret: null,
  previousSecretUntil: null,
  disabledAt: null,
  disabledReason: null,
  failingSince: null,
  createdAt: T0,
  updatedAt: T0,
  ...more,
})
const delivery = (id: string, endpointId: string, when = T0, owner = 'acme') => ({
  ...newDelivery(
    { id: endpointId, owner },
    { id: `msg_${id}`, type: 'loan.created', data: { id }, at: when },
  ),
  id,
})

function storeContract(open: () => WebhookStore) {
  let store: WebhookStore
  beforeAll(() => {
    store = open()
  })

  it('keeps an endpoint as it was given, and lists by owner, oldest first', async () => {
    const full = endpoint('e1', {
      description: 'Main “hook” 📚',
      previousSecret: 'v2:old',
      previousSecretUntil: at('2026-01-02T00:00:00.001Z'),
      createdAt: at('2026-01-01T11:00:00Z'),
    })
    await store.insertEndpoint(full)
    await store.insertEndpoint(endpoint('e2', { events: [] }))
    await store.insertEndpoint(endpoint('e3', { owner: 'other' }))
    expect(await store.getEndpoint('e1')).toEqual(full)
    expect(await store.getEndpoint('nope')).toBeUndefined()
    expect((await store.listEndpoints('acme')).map((e) => e.id)).toEqual(['e2', 'e1'])
  })

  it('changes an endpoint, and disables it once', async () => {
    const off = { disabledAt: at('2026-01-03T00:00:00Z'), disabledReason: 'gone' }
    expect(await store.updateEndpoint('e2', off, { onlyEnabled: true })).toBe(true)
    expect(await store.updateEndpoint('e2', off, { onlyEnabled: true })).toBe(false)
    expect(await store.getEndpoint('e2')).toMatchObject(off)
    expect(await store.updateEndpoint('nope', off)).toBe(false)
  })

  it('adds a delivery once, however often it is given', async () => {
    const first = delivery('d1', 'e1')
    await store.insertDeliveries([first])
    await store.insertDeliveries([{ ...first, body: 'changed' }, delivery('d2', 'e1')])
    expect(await store.getDelivery('d1')).toEqual(first)
    expect(await store.getDelivery('d2')).toBeDefined()
    await store.insertDeliveries([])
  })

  it('finds what is due, longest waiting first, without busy endpoints', async () => {
    const later = at('2026-01-01T10:00:05Z')
    await store.insertDeliveries([
      delivery('d3', 'e3', at('2026-01-01T09:00:00Z'), 'other'),
      delivery('d4', 'e3', at('2026-01-01T12:00:00Z'), 'other'),
    ])
    const ids = async (limit: number, exceptEndpoints: string[] = []) =>
      (await store.dueDeliveries({ now: later, limit, exceptEndpoints })).map((d) => d.id)
    const all = await ids(10)
    expect(all[0]).toBe('d3')
    expect([...all].sort()).toEqual(['d1', 'd2', 'd3'])
    expect(await ids(1)).toEqual(['d3'])
    expect((await ids(10, ['e1', 'e9'])).sort()).toEqual(['d3'])
  })

  it('gives a delivery to one of many that ask at once', async () => {
    const now = at('2026-01-01T10:00:05Z')
    const until = at('2026-01-01T10:01:00Z')
    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.claimDeliveries({ ids: ['d1', 'd2'], lockedBy: `w${i}`, now, until }),
      ),
    )
    expect(
      claims
        .flat()
        .map((d) => d.id)
        .sort(),
    ).toEqual(['d1', 'd2'])
    expect(claims.flat()[0]?.lockedUntil).toEqual(until)
    // locked ones are not due until the lock runs out
    const due = async (when: Date) =>
      (await store.dueDeliveries({ now: when, limit: 10, exceptEndpoints: [] })).map((d) => d.id)
    expect(await due(now)).toEqual(['d3'])
    expect((await due(at('2026-01-01T10:01:01Z'))).sort()).toEqual(['d1', 'd2', 'd3'])
    expect(await store.claimDeliveries({ ids: [], lockedBy: 'w', now, until })).toEqual([])
  })

  it('records an outcome only for whoever holds the lock', async () => {
    const lockedBy = (await store.getDelivery('d1'))?.lockedBy as string
    const log = [
      {
        at: '2026-01-01T10:00:06.000Z',
        durationMs: 12,
        status: 200,
        error: null,
        response: '“ok”',
      },
    ]
    const done = {
      status: 'delivered' as const,
      attempts: 1,
      nextAttemptAt: null,
      finishedAt: at('2026-01-01T10:00:06Z'),
      lockedBy: null,
      lockedUntil: null,
      log,
    }
    expect(await store.updateDelivery('d1', done, { lockedBy: 'someone else' })).toBe(false)
    expect(await store.updateDelivery('d1', done, { lockedBy })).toBe(true)
    expect(await store.getDelivery('d1')).toMatchObject(done)
  })

  it('pages the log, newest first, with filters', async () => {
    const list = async (filter: object) => {
      const r = await store.listDeliveries({ owner: 'other', limit: 10, offset: 0, ...filter })
      return [r.rows.map((d) => d.id), r.total]
    }
    expect(await list({})).toEqual([['d4', 'd3'], 2])
    expect(await list({ limit: 1, offset: 1 })).toEqual([['d3'], 2])
    expect(await list({ owner: 'acme', status: 'delivered' })).toEqual([['d1'], 1])
    expect(await list({ endpointId: 'e1' })).toEqual([[], 0])
    expect(await list({ eventType: 'fine.paid' })).toEqual([[], 0])
  })

  it('deletes old finished deliveries, never waiting ones', async () => {
    await store.deleteFinishedDeliveries(T0)
    expect(await store.getDelivery('d1')).toBeDefined()
    await store.deleteFinishedDeliveries(at('2027-01-01T00:00:00Z'))
    expect(await store.getDelivery('d1')).toBeUndefined()
    expect(await store.getDelivery('d2')).toBeDefined()
  })

  it('removes an endpoint with its deliveries', async () => {
    await store.deleteEndpoint('e1')
    expect(await store.getEndpoint('e1')).toBeUndefined()
    expect(await store.getDelivery('d2')).toBeUndefined()
    expect(await store.getDelivery('d3')).toBeDefined()
  })
}

describe('memory', () => storeContract(memoryWebhookStore))

describe('SQLite', () => {
  const db = sqliteClient(new BunSqlite(':memory:'))
  db.run(sql`create table webhook_endpoints (id text primary key, owner text not null, url text not null,
    description text, events text not null, secret text not null, previous_secret text,
    previous_secret_until integer, disabled_at integer, disabled_reason text, failing_since integer,
    created_at integer not null, updated_at integer not null)`)
  db.run(sql`create table webhook_deliveries (id text primary key, endpoint_id text not null,
    owner text not null, message_id text not null, event_type text not null, body text not null,
    status text not null, attempts integer not null, next_attempt_at integer, locked_by text,
    locked_until integer, log text not null, created_at integer not null, finished_at integer)`)
  storeContract(() =>
    sqlite.drizzleWebhookStore(db, {
      endpoints: sqlite.webhookEndpointTable(),
      deliveries: sqlite.webhookDeliveryTable(),
    }),
  )
})

if (pgReachable) {
  await pgSql`drop table if exists wh_store_endpoints, wh_store_deliveries`
  await pgSql`create table wh_store_endpoints (id text primary key, owner text not null, url text not null,
    description text, events jsonb not null, secret text not null, previous_secret text,
    previous_secret_until timestamptz, disabled_at timestamptz, disabled_reason text,
    failing_since timestamptz, created_at timestamptz not null, updated_at timestamptz not null)`
  await pgSql`create table wh_store_deliveries (id text primary key, endpoint_id text not null,
    owner text not null, message_id text not null, event_type text not null, body text not null,
    status text not null, attempts integer not null, next_attempt_at timestamptz, locked_by text,
    locked_until timestamptz, log jsonb not null, created_at timestamptz not null, finished_at timestamptz)`
}
describe.skipIf(!pgReachable)('Postgres', () => {
  storeContract(() =>
    pg.drizzleWebhookStore(pgClient({ client: pgSql }), {
      endpoints: pg.webhookEndpointTable('wh_store_endpoints'),
      deliveries: pg.webhookDeliveryTable('wh_store_deliveries'),
    }),
  )
})

if (mysqlReachable) {
  await pool.query('drop table if exists wh_store_endpoints')
  await pool.query('drop table if exists wh_store_deliveries')
  await pool.query(`create table wh_store_endpoints (id varchar(64) primary key, owner varchar(255) not null,
    url text not null, description text, events json not null, secret text not null, previous_secret text,
    previous_secret_until datetime(3), disabled_at datetime(3), disabled_reason text,
    failing_since datetime(3), created_at datetime(3) not null, updated_at datetime(3) not null)`)
  await pool.query(`create table wh_store_deliveries (id varchar(64) primary key, endpoint_id varchar(64) not null,
    owner varchar(255) not null, message_id varchar(64) not null, event_type varchar(255) not null,
    body mediumtext not null, status varchar(16) not null, attempts int not null,
    next_attempt_at datetime(3), locked_by varchar(64), locked_until datetime(3), log json not null,
    created_at datetime(3) not null, finished_at datetime(3))`)
}
describe.skipIf(!mysqlReachable)('MySQL', () => {
  storeContract(() =>
    mysql.drizzleWebhookStore(mysqlClient({ client: pool }), {
      endpoints: mysql.webhookEndpointTable('wh_store_endpoints'),
      deliveries: mysql.webhookDeliveryTable('wh_store_deliveries'),
    }),
  )
})

afterAll(async () => {
  if (pgReachable) await pgSql`drop table if exists wh_store_endpoints, wh_store_deliveries`
  if (mysqlReachable)
    await pool.query('drop table if exists wh_store_endpoints, wh_store_deliveries')
  await pgSql.close()
  await pool.end()
})
