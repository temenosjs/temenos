// The whole path on Postgres: the outbox, transactions, and two instances sharing the tables.
import { afterAll, describe, expect, it } from 'bun:test'
import { drizzle, outboxTable } from '@temenosjs/drizzle'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, database, emit, event, runWithContext, t, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { deliverWebhooks, webhookDeliveries, webhookEndpoints, webhooks } from '../src'
import { drizzleWebhookStore, webhookDeliveryTable, webhookEndpointTable } from '../src/drizzle'

process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')
const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('webhook app tests skipped: run `docker compose up -d postgres`')
const db = database(drizzleClient({ client }))
const store = drizzleWebhookStore(db, {
  endpoints: webhookEndpointTable('wh_app_endpoints'),
  deliveries: webhookDeliveryTable('wh_app_deliveries'),
})
const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

const drop = () => client`drop table if exists wh_app_endpoints, wh_app_deliveries, wh_app_outbox`
if (reachable) {
  await drop()
  await client`create table wh_app_endpoints (id text primary key, owner text not null, url text not null,
    description text, events jsonb not null, secret text not null, previous_secret text,
    previous_secret_until timestamptz, disabled_at timestamptz, disabled_reason text,
    failing_since timestamptz, created_at timestamptz not null, updated_at timestamptz not null)`
  await client`create table wh_app_deliveries (id text primary key, endpoint_id text not null,
    owner text not null, message_id text not null, event_type text not null, body text not null,
    status text not null, attempts integer not null, next_attempt_at timestamptz, locked_by text,
    locked_until timestamptz, log jsonb not null, created_at timestamptz not null, finished_at timestamptz)`
  await client`create table wh_app_outbox (id text primary key, name text not null, payload jsonb not null,
    request_id text, user_id text, tenant_id text, created_at timestamptz not null default now(),
    attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
    locked_until timestamptz, delivered_at timestamptz, failed_at timestamptz, last_error text,
    done jsonb not null default '[]')`
}
afterAll(async () => {
  if (reachable) await drop()
  await client.close()
})

const got: string[] = []
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    got.push(((await request.json()) as { data: { loanId: string } }).data.loanId)
    await Bun.sleep(5)
    return new Response('ok')
  },
})
afterAll(() => server.stop(true))

const instance = (deliver: boolean) =>
  createApp({ logger: { level: 'silent' } })
    .use(drizzle(db, { outbox: outboxTable('wh_app_outbox') }))
    .use(webhooks({ store, events: [LoanCreated], deliver, concurrencyPerEndpoint: 4 }))
const acme = { tenantId: 'acme' }

describe.skipIf(!reachable)('on Postgres', () => {
  it('sends what a committed transaction emitted, and nothing of one that rolled back', async () => {
    const test = testApp(instance(false))
    try {
      await runWithContext(test, acme, async () => {
        await webhookEndpoints.create({ url: `http://localhost:${server.port}/` })
        await transaction(async () => emit(LoanCreated, { loanId: 'kept' }))
        await transaction(async () => {
          emit(LoanCreated, { loanId: 'dropped' })
          throw new Error('roll back')
        }).catch(() => {})
      })
      await test.events.flush()
      expect(await runWithContext(test, acme, deliverWebhooks)).toBe(1)
      expect(got.splice(0)).toEqual(['kept'])
      const { data } = await runWithContext(test, acme, () => webhookDeliveries.list())
      expect(data[0]).toMatchObject({ status: 'delivered', payload: { data: { loanId: 'kept' } } })
    } finally {
      await test.stop()
    }
  })

  it('two instances share the work, and each delivery is sent once', async () => {
    const one = testApp(instance(true))
    const two = testApp(instance(true))
    try {
      await two.ready()
      await runWithContext(one, acme, () => {
        for (let i = 0; i < 40; i++) emit(LoanCreated, { loanId: `l-${i}` })
      })
      const end = Date.now() + 10_000
      for (;;) {
        const pending = await runWithContext(one, acme, () =>
          webhookDeliveries.list({ status: 'delivered', limit: 1 }),
        )
        if (pending.meta.total === 41) break
        if (Date.now() > end) throw new Error(`only ${pending.meta.total} of 41 delivered`)
        await Bun.sleep(20)
      }
      expect(got).toHaveLength(40)
      expect(new Set(got).size).toBe(40)
    } finally {
      await one.stop()
      await two.stop()
    }
  }, 20_000)

  it("joins a rollback test's transaction and leaves nothing behind", async () => {
    const before = (await client`select count(*)::int as n from wh_app_endpoints`)[0].n
    const test = testApp(instance(false), { database: 'rollback' })
    await runWithContext(test, acme, async () => {
      await webhookEndpoints.create({ url: `http://localhost:${server.port}/` })
      expect(await webhookEndpoints.list()).toHaveLength(before + 1)
    })
    await test.stop()
    expect((await client`select count(*)::int as n from wh_app_endpoints`)[0].n).toBe(before)
  })
})
