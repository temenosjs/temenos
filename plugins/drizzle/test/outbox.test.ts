import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, database, emit, event, on, t, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle, outboxTable } from '../src'
import { outboxStore } from '../src/outbox'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('outbox tests skipped: run `docker compose up -d postgres`')

const db = database(drizzleClient({ client }))
const outbox = outboxTable('ob_events')
const store = outboxStore(db, outbox)
const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))
const entry = (id: string) => ({
  id,
  name: 'loan.created',
  payload: { loanId: id },
  requestId: 'req-1',
  userId: 'member-1',
})
const rows = () =>
  client`select id, attempts, delivered_at, failed_at, last_error, done from ob_events order by id`

afterAll(async () => {
  if (reachable) await client`drop table if exists ob_events`
  await client.close()
})

describe.skipIf(!reachable)('the Postgres outbox', () => {
  beforeEach(async () => {
    await client`drop table if exists ob_events`
    await client`create table ob_events (
      id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
      created_at timestamptz not null default now(), attempts integer not null default 0,
      next_attempt_at timestamptz not null default now(), locked_until timestamptz,
      delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`
  })

  it('stores an event with its data in one transaction, and rolls both back together', async () => {
    const app = createApp()
      .use(drizzle(db, { outbox }))
      .use(on(LoanCreated, () => {}))
      .get('/ok', () =>
        transaction(async () => {
          emit(LoanCreated, { loanId: 'kept' })
          return 'ok'
        }),
      )
      .get('/bad', () =>
        transaction(async () => {
          emit(LoanCreated, { loanId: 'dropped' })
          throw new Error('rollback')
        }),
      )
    const tapp = testApp(app)
    await app.handle(new Request('http://localhost/ok'))
    await app.handle(new Request('http://localhost/bad'))
    await tapp.events.flush()
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0].delivered_at).not.toBeNull()
    const [kind] =
      await client`select jsonb_typeof(payload) as p, jsonb_typeof(done) as d from ob_events`
    expect(kind).toEqual({ p: 'object', d: 'array' })
    await tapp.stop()
  })

  it('claims an event once while it is leased, even from two stores at once', async () => {
    await store.write(undefined, entry('a'))
    const other = outboxStore(db, outbox)
    const claims = await Promise.all([
      store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
      other.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
    ])
    expect(claims.flat()).toHaveLength(1)
    expect(claims.flat()[0]).toMatchObject({
      id: 'a',
      attempts: 1,
      payload: { loanId: 'a' },
      done: [],
    })
  })

  it('hands an event out again after its lease expires (crash recovery)', async () => {
    await store.write(undefined, entry('a'))
    expect(await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 1 })).toHaveLength(1)
    await Bun.sleep(20)
    const again = await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    expect(again.map((e) => e.attempts)).toEqual([2])
  })

  it('retries later, remembers finished listeners, completes and dead-letters', async () => {
    await store.write(undefined, entry('a'))
    await store.write(undefined, entry('b'))
    // the backlog for /metrics (ADR-112)
    const waiting = await store.backlog?.()
    expect(waiting?.pending).toBe(2)
    expect(Math.abs(Date.now() - (waiting?.oldestAt?.getTime() ?? 0))).toBeLessThan(60_000)
    await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    await store.retry('a', {
      done: ['x'],
      error: 'x: later',
      retryAt: new Date(Date.now() + 60_000),
    })
    await store.retry('b', { done: [], error: 'e', retryAt: new Date(Date.now() - 1000) })
    const due = await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    expect(due.map((e) => e.id)).toEqual(['b'])
    await store.complete('b')
    await store.fail('a', { done: ['x'], error: 'gave up' })
    const [a, b] = await rows()
    expect(a.failed_at).not.toBeNull()
    expect(a.done).toEqual(['x'])
    expect(b.delivered_at).not.toBeNull()
    expect(await store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })).toHaveLength(
      0,
    )
    expect(await store.backlog?.()).toEqual({ pending: 0, oldestAt: null })
    // the dead letter is listed, and tried again with all its tries (ADR-160)
    const dead = store.deadLetters
    expect(await dead?.count()).toBe(1)
    const [letter] = (await dead?.list({ limit: 10 })) ?? []
    expect(letter).toMatchObject({
      id: 'a',
      error: 'gave up',
      done: ['x'],
      payload: { loanId: 'a' },
    })
    expect(Math.abs((letter?.failedAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
    expect(await dead?.retry('nobody')).toBe(false)
    expect(await dead?.discard('nobody')).toBe(false)
    expect(await dead?.retry('a')).toBe(true)
    expect(await dead?.retry('a')).toBe(false)
    expect(await dead?.discard('a')).toBe(false)
    expect(await dead?.count()).toBe(0)
    const redelivered = await store.claim({ names: ['loan.created'], limit: 10, leaseMs: 60_000 })
    expect(redelivered).toMatchObject([{ id: 'a', attempts: 1, done: ['x'] }])
    await store.fail('a', { done: ['x'], error: 'gave up' })
    expect(await dead?.discard('a')).toBe(true)
    expect(await dead?.count()).toBe(0)
  })

  it('prunes delivered events that are old enough, and nothing else (ADR-155)', async () => {
    for (const id of ['old1', 'old2', 'old3', 'new', 'waiting', 'dead'])
      await store.write(undefined, entry(id))
    for (const id of ['old1', 'old2', 'old3', 'new']) await store.complete(id)
    await store.fail('dead', { done: [], error: 'gave up' })
    await client`update ob_events set created_at = now() - interval '9 days'`
    await client`update ob_events set failed_at = now() - interval '9 days' where id = 'dead'`
    await client`update ob_events set delivered_at = now() - interval '8 days' where id like 'old%'`
    const olderThan = new Date(Date.now() - 7 * 86_400_000)
    expect(await store.prune?.({ olderThan, limit: 2 })).toBe(2)
    // two instances at once: each row goes once, neither waits or fails
    const both = await Promise.all([
      store.prune?.({ olderThan, limit: 2 }),
      store.prune?.({ olderThan, limit: 2 }),
    ])
    expect(both.reduce<number>((sum, n) => sum + (n ?? 0), 0)).toBe(1)
    expect((await rows()).map((r: { id: string }) => r.id)).toEqual(['dead', 'new', 'waiting'])
  })

  it('ignores events nobody in this app listens to', async () => {
    await store.write(undefined, entry('a'))
    expect(await store.claim({ names: ['fine.paid'], limit: 5, leaseMs: 60_000 })).toHaveLength(0)
  })

  it('works in rollback test mode: the event is delivered inside the test transaction', async () => {
    const seen: string[] = []
    const app = createApp()
      .use(drizzle(db, { outbox }))
      .use(on(LoanCreated, (p) => void seen.push(p.loanId)))
      .post('/loans', () =>
        transaction(async () => {
          emit(LoanCreated, { loanId: 'r1' })
          return { ok: true }
        }),
      )
    const tapp = testApp(app, { database: 'rollback' })
    await tapp.client.loans.post()
    await tapp.events.flush()
    expect(seen).toEqual(['r1'])
    await tapp.stop()
    expect(await rows()).toHaveLength(0)
  })
})
