import { afterAll, beforeEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, client, notified } from './events'

const reachable = await client`select 1`.then(
  () => true,
  () => false,
)

beforeEach(async () => {
  if (!reachable) return
  notified.length = 0
  await client`drop table if exists guide_outbox`
  await client`create table guide_outbox (
    id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
    created_at timestamptz not null default now(), attempts integer not null default 0,
    next_attempt_at timestamptz not null default now(), locked_until timestamptz,
    delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_outbox`
  await client.close()
})

it.skipIf(!reachable)(
  'the events guide behaves as written: stored, then delivered once',
  async () => {
    const t = testApp(app)
    const res = await t.as('member-1').loans.post({ bookId: 7 })
    expect(res.status).toBe(201)
    await t.events.flush()
    expect(notified).toEqual(['loan-7'])
    const [row] = await client`select name, delivered_at from guide_outbox`
    expect(row.name).toBe('loan.created')
    expect(row.delivered_at).not.toBeNull()
    await t.stop()
  },
)
