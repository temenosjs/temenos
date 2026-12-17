// ADR-130: an in-process event's listeners run in the tenant it was emitted in, through the outbox
// (first delivery and the relay's retry), and an outbox table made before the tenant_id column keeps working.

import { Database as BunDatabase } from 'bun:sqlite'
import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { drizzle as bunSqlite } from 'drizzle-orm/bun-sqlite'
import {
  createApp,
  currentTenant,
  database,
  emit,
  event,
  logger,
  on,
  t,
  tenantFromHeader,
  transaction,
} from 'temenos'
import { testApp } from 'temenos/testing'
import { relayOnce } from '../../../packages/temenos/src/events/engine'
import { registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle, outboxTable } from '../src'
import { outboxStore } from '../src/outbox'
import { outboxTable as sqliteOutboxTable } from '../src/sqlite'
import { outboxStore as sqliteOutboxStore } from '../src/sqlite/outbox'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('outbox tenant tests skipped: run `docker compose up -d postgres`')

const db = database(drizzleClient({ client }))
const outbox = outboxTable('obt_events')
const FinePaid = event('fine.paid', t.Object({ fineId: t.String() }))

const createTable = (withTenant: boolean) =>
  client.unsafe(`create table obt_events (
    id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
    ${withTenant ? 'tenant_id text,' : ''}
    created_at timestamptz not null default now(), attempts integer not null default 0,
    next_attempt_at timestamptz not null default now(), locked_until timestamptz,
    delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`)

function app(seen: Array<string | null>, failFirst = false) {
  let failed = false
  return createApp({ tenant: tenantFromHeader('x-tenant') })
    .use(drizzle(db, { outbox }))
    .use(
      on(FinePaid, async function recordTenant() {
        if (failFirst && !failed) {
          failed = true
          throw new Error('not yet')
        }
        seen.push(currentTenant())
      }),
    )
    .post('/fines/:id/pay', ({ params }) =>
      transaction(async () => {
        emit(FinePaid, { fineId: params.id })
        return 'ok'
      }),
    )
    .post('/fines/:id/pay-now', ({ params }) => {
      // outside a transaction: written on its own, then delivered
      emit(FinePaid, { fineId: params.id })
      return 'ok'
    })
}

const pay = (
  server: { handle(r: Request): Promise<Response> | Response },
  path: string,
  tenant?: string,
) =>
  server.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: tenant ? { 'x-tenant': tenant } : {},
    }),
  )

afterAll(async () => {
  if (reachable) await client`drop table if exists obt_events`
  await client.close()
})

describe.skipIf(!reachable)('tenants of in-process events (ADR-130)', () => {
  beforeEach(async () => {
    await client`drop table if exists obt_events`
  })

  it('runs listeners in the tenant the event was emitted in, and stores it', async () => {
    await createTable(true)
    const seen: Array<string | null> = []
    const server = app(seen)
    const tapp = testApp(server)
    await pay(server, '/fines/f1/pay', 'acme')
    await pay(server, '/fines/f2/pay-now', 'globex')
    await pay(server, '/fines/f3/pay')
    await tapp.events.flush()
    expect(seen.sort()).toEqual(['acme', 'globex', null].sort() as Array<string | null>)
    const stored =
      await client`select payload->>'fineId' as fine, tenant_id from obt_events order by 1`
    expect(stored).toEqual([
      { fine: 'f1', tenant_id: 'acme' },
      { fine: 'f2', tenant_id: 'globex' },
      { fine: 'f3', tenant_id: null },
    ])
    await tapp.stop()
  })

  it('keeps the tenant when the relay retries a failed listener', async () => {
    await createTable(true)
    const seen: Array<string | null> = []
    const server = app(seen, true)
    const tapp = testApp(server)
    await pay(server, '/fines/f1/pay', 'acme')
    await tapp.events.flush()
    expect(seen).toEqual([])
    // due again at once, then claimed by the relay with its tenant
    await client`update obt_events set next_attempt_at = now() - interval '1 second'`
    const registry = registryOf(server)
    if (!registry) throw new Error('no registry')
    await relayOnce(registry)
    await tapp.events.flush()
    expect(seen).toEqual(['acme'])
    await tapp.stop()
  })

  it('works with a table made before tenant_id: no tenant, one warning', async () => {
    await createTable(false)
    const warn = spyOn(logger, 'warn')
    try {
      const seen: Array<string | null> = []
      const server = createApp({ tenant: tenantFromHeader('x-tenant') })
        .use(drizzle(db, { outbox: outboxTable('obt_events') }))
        .use(
          on(FinePaid, async function recordTenant() {
            seen.push(currentTenant())
          }),
        )
        .post('/fines/:id/pay', ({ params }) =>
          transaction(async () => {
            emit(FinePaid, { fineId: params.id })
            return 'ok'
          }),
        )
      const tapp = testApp(server)
      await pay(server, '/fines/f1/pay', 'acme')
      await pay(server, '/fines/f2/pay', 'acme')
      await tapp.events.flush()
      expect(seen).toEqual([null, null])
      const warnings = warn.mock.calls.filter((c) => String(c[0]).includes('no tenant_id column'))
      expect(warnings).toHaveLength(1)
      await tapp.stop()
    } finally {
      warn.mockRestore()
    }
  })

  it('the store returns the tenant it wrote', async () => {
    await createTable(true)
    const store = outboxStore(db, outbox)
    await store.write(undefined, {
      id: 'a',
      name: 'fine.paid',
      payload: { fineId: 'a' },
      requestId: null,
      userId: null,
      tenantId: 'acme',
    })
    const [claimed] = await store.claim({ names: ['fine.paid'], limit: 5, leaseMs: 60_000 })
    expect(claimed?.tenantId).toBe('acme')
  })
})

describe('tenants in the SQLite outbox (ADR-130)', () => {
  const entry = (id: string, tenantId: string | null) => ({
    id,
    name: 'fine.paid',
    payload: { fineId: id },
    requestId: null,
    userId: null,
    tenantId,
  })
  const columns = `id text primary key, name text not null, payload text not null, request_id text, user_id text,
    %TENANT% created_at integer not null default 0, attempts integer not null default 0,
    next_attempt_at integer not null default 0, locked_until integer, delivered_at integer,
    failed_at integer, last_error text, done text not null default '[]'`

  for (const withTenant of [true, false]) {
    it(withTenant ? 'stores and returns the tenant' : 'works without the column', async () => {
      const sqlite = new BunDatabase(':memory:')
      sqlite.run(
        `create table sq_tenant_events (${columns.replace('%TENANT%', withTenant ? 'tenant_id text,' : '')})`,
      )
      const store = sqliteOutboxStore(bunSqlite(sqlite), sqliteOutboxTable('sq_tenant_events'))
      await store.write(undefined, entry('a', 'acme'))
      await store.write(undefined, entry('b', null))
      const claimed = await store.claim({ names: ['fine.paid'], limit: 5, leaseMs: 60_000 })
      const tenants = Object.fromEntries(claimed.map((e) => [e.id, e.tenantId]))
      expect(tenants).toEqual(withTenant ? { a: 'acme', b: null } : { a: null, b: null })
      sqlite.close()
    })
  }
})
