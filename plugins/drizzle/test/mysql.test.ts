import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { eq } from 'drizzle-orm'
import { createApp, Database, emit, event, on, t, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle as mysqlPlugin } from '../src/mysql'
import { notDeleted } from '../src/mysql/columns'
import { app, db, loans, members, outboxEvents, pool, resetTables } from './fixtures/mysql'

const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
if (!reachable) console.warn('MySQL tests skipped: run `docker compose up -d mysql`')

afterAll(async () => {
  if (reachable) {
    await pool.query('set foreign_key_checks = 0')
    await pool.query('drop table if exists my_loans, my_members, my_outbox, my_files')
  }
  // the pool is not ended here: it is shared through fixtures/mysql.ts by every MySQL test file in the
  // process, and ending it made the files that ran after this one skip their MySQL tests
})

const providerOf = async () => {
  await app.handle(new Request('http://localhost/none'))
  const provider = getProvider(registryOf(app), Database)
  if (!provider) throw new Error('no Database provider')
  return provider
}

describe.skipIf(!reachable)('@temenosjs/drizzle/mysql: errors', () => {
  beforeEach(resetTables)

  it('a duplicate email: 409 DUPLICATE naming the field, never the value', async () => {
    const t1 = testApp(app).as('lib-1')
    expect((await t1.members.post({ email: 'ann@example.com', name: 'Ann' })).status).toBe(201)
    const res = await t1.members.post({ email: 'ann@example.com', name: 'Other' })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'DUPLICATE', field: 'email' })
    expect(JSON.stringify(res.error?.value)).not.toContain('ann@example.com')
  })

  it('a loan for a member that does not exist: 409 REFERENCE_ERROR naming memberId', async () => {
    const res = await testApp(app).as('lib-1').loans.post({ memberId: 999, bookId: 1 })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'REFERENCE_ERROR', field: 'memberId' })
  })

  it('deleting a member that has loans: the classifier says referenced', async () => {
    await db.insert(members).values({ email: 'a@example.com', name: 'A' })
    await db.insert(loans).values({ memberId: 1, bookId: 1 })
    const provider = await providerOf()
    const error = await db
      .delete(members)
      .where(eq(members.id, 1))
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    expect(provider.classify?.(error)).toEqual({
      kind: 'foreign-key',
      constraint: 'my_loans_member_fk',
      fields: ['id'],
      referenced: true,
    })
  })

  it('a null in a not-null column is a not-null violation naming the property', async () => {
    const provider = await providerOf()
    const error = await db
      .insert(members)
      .values({ email: null as never, name: 'A' })
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    expect(provider.classify?.(error)).toMatchObject({ kind: 'not-null', fields: ['email'] })
  })

  it('an error that is not an integrity violation is left alone', async () => {
    const provider = await providerOf()
    expect(provider.classify?.(new Error('boom'))).toBeUndefined()
    const error = await db.execute('select * from nope' as never).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(provider.classify?.(error)).toBeUndefined()
  })
})

describe.skipIf(!reachable)('@temenosjs/drizzle/mysql: transactions', () => {
  beforeEach(resetTables)
  const count = async () =>
    Number(
      (
        (await pool.query('select count(*) n from my_members')) as unknown as [{ n: number }[]]
      )[0][0]?.n,
    )

  it('commits, rolls back on a throw, and nested transactions use savepoints', async () => {
    const provider = await providerOf()
    await provider.transaction(async () => {
      await db.insert(members).values({ email: 'a@example.com', name: 'A' })
    })
    expect(await count()).toBe(1)

    await provider.transaction(async (tx) => {
      await provider
        .transaction(async (inner) => {
          await (inner as typeof db).insert(members).values({ email: 'b@example.com', name: 'B' })
          throw new Error('inner')
        }, tx)
        .catch(() => {})
      await (tx as typeof db).insert(members).values({ email: 'c@example.com', name: 'C' })
    })
    expect(await count()).toBe(2) // a and c; b rolled back with its savepoint
  })

  it('testApp rollback mode undoes a request, jobs included', async () => {
    const t1 = testApp(app, { database: 'rollback' })
    expect((await t1.as('lib-1').members.post({ email: 'r@example.com', name: 'R' })).status).toBe(
      201,
    )
    await t1.stop()
    expect(await count()).toBe(0)
  })
})

describe.skipIf(!reachable)('@temenosjs/drizzle/mysql: tryLock', () => {
  it('lets one holder run while another asks, then frees the lock', async () => {
    const { tryLock } = await providerOf()
    if (!tryLock) throw new Error('no tryLock')
    const log: string[] = []
    const first = tryLock('k1', async () => {
      log.push('first:start')
      await Bun.sleep(150)
      log.push('first:end')
    })
    await Bun.sleep(50)
    expect(await tryLock('k1', async () => void log.push('second'))).toBe(false)
    expect(await first).toBe(true)
    expect(await tryLock('k1', async () => void log.push('third'))).toBe(true)
    expect(log).toEqual(['first:start', 'first:end', 'third'])
  })

  it('a throwing run frees its lock; long keys work', async () => {
    const { tryLock } = await providerOf()
    if (!tryLock) throw new Error('no tryLock')
    await expect(
      tryLock('x'.repeat(200), async () => {
        throw new Error('no')
      }),
    ).rejects.toThrow('no')
    expect(await tryLock('x'.repeat(200), async () => {})).toBe(true)
  })
})

describe.skipIf(!reachable)('@temenosjs/drizzle/mysql: outbox and files', () => {
  beforeEach(resetTables)

  it('stores, claims, retries, completes and fails entries', async () => {
    const { outbox } = await providerOf()
    if (!outbox) throw new Error('no outbox')
    const entry = (id: string) => ({
      id,
      name: 'loan.created',
      payload: { loanId: id },
      requestId: 'r',
      userId: 'u',
    })
    await outbox.write(undefined, entry('e1'))
    await outbox.write(undefined, entry('e2'))
    // the backlog for /metrics (ADR-112): both wait, the oldest a moment ago
    const waiting = await outbox.backlog?.()
    expect(waiting?.pending).toBe(2)
    expect(Math.abs(Date.now() - (waiting?.oldestAt?.getTime() ?? 0))).toBeLessThan(60_000)
    const claimed = await outbox.claim({ names: ['loan.created'], limit: 10, leaseMs: 30_000 })
    expect(claimed.map((c) => c.id).sort()).toEqual(['e1', 'e2'])
    expect(claimed[0]).toMatchObject({ attempts: 1, done: [], requestId: 'r', userId: 'u' })
    expect(claimed[0]?.payload).toEqual({ loanId: claimed[0]?.id })
    // leased: a second claim gets nothing
    expect(await outbox.claim({ names: ['loan.created'], limit: 10, leaseMs: 30_000 })).toEqual([])
    await outbox.complete('e1')
    await outbox.retry('e2', { done: ['a'], error: 'x', retryAt: new Date(Date.now() - 1000) })
    const again = await outbox.claim({ names: ['loan.created'], limit: 10, leaseMs: 30_000 })
    expect(again).toHaveLength(1)
    expect(again[0]).toMatchObject({ id: 'e2', attempts: 2, done: ['a'] })
    await outbox.fail('e2', { done: ['a'], error: 'gave up' })
    expect(await outbox.claim({ names: ['loan.created'], limit: 10, leaseMs: 30_000 })).toEqual([])
    expect(await outbox.backlog?.()).toEqual({ pending: 0, oldestAt: null })
    // e1 was delivered, e2 is a dead letter: only e1 goes, once it is old enough (ADR-155)
    const minute = 60_000
    const prune = (at: number) => outbox.prune?.({ olderThan: new Date(at), limit: 10 })
    expect(await prune(Date.now() - minute)).toBe(0)
    expect(await prune(Date.now() + minute)).toBe(1)
    expect(await prune(Date.now() + minute)).toBe(0)
    // the dead letter is listed, and tried again with all its tries (ADR-160)
    const dead = outbox.deadLetters
    expect(await dead?.count()).toBe(1)
    const [letter] = (await dead?.list({ limit: 10 })) ?? []
    expect(letter).toMatchObject({
      id: 'e2',
      error: 'gave up',
      done: ['a'],
      payload: { loanId: 'e2' },
    })
    expect(Math.abs((letter?.failedAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
    expect(await dead?.retry('nobody')).toBe(false)
    expect(await dead?.discard('nobody')).toBe(false)
    expect(await dead?.retry('e2')).toBe(true)
    expect(await dead?.retry('e2')).toBe(false)
    expect(await dead?.discard('e2')).toBe(false)
    expect(await dead?.count()).toBe(0)
    const redelivered = await outbox.claim({ names: ['loan.created'], limit: 10, leaseMs: 60_000 })
    expect(redelivered).toMatchObject([{ id: 'e2', attempts: 1, done: ['a'] }])
    await outbox.fail('e2', { done: ['a'], error: 'gave up' })
    expect(await dead?.discard('e2')).toBe(true)
    expect(await dead?.count()).toBe(0)
  })

  it('stores an event with its data in one transaction, and rolls both back together', async () => {
    const Created = event('member.created', t.Object({ email: t.String() }))
    const seen: string[] = []
    const eventApp = createApp()
      .use(mysqlPlugin(db, { outbox: outboxEvents }))
      .use(on(Created, (payload) => void seen.push(payload.email)))
      .get('/ok', () =>
        transaction(async () => {
          await db.insert(members).values({ email: 'kept@example.com', name: 'K' })
          emit(Created, { email: 'kept@example.com' })
          return 'ok'
        }),
      )
      .get('/bad', () =>
        transaction(async () => {
          await db.insert(members).values({ email: 'dropped@example.com', name: 'D' })
          emit(Created, { email: 'dropped@example.com' })
          throw new Error('rollback')
        }),
      )
    const tapp = testApp(eventApp)
    await eventApp.handle(new Request('http://localhost/ok'))
    await eventApp.handle(new Request('http://localhost/bad'))
    await tapp.events.flush()
    expect(seen).toEqual(['kept@example.com'])
    const [stored] = (await pool.query(
      'select delivered_at, json_type(payload) p from my_outbox',
    )) as unknown as [{ delivered_at: unknown; p: string }[]]
    expect(stored).toHaveLength(1)
    expect(stored[0]?.delivered_at).not.toBeNull()
    expect(stored[0]?.p).toBe('OBJECT')
    await tapp.stop()
  })

  it('records files, confirms them, and lists unconfirmed ones', async () => {
    const { files } = await providerOf()
    if (!files) throw new Error('no files')
    const record = (key: string) => ({
      key,
      size: 3,
      contentType: 'text/plain',
      private: true,
      pii: false,
      owner: null,
    })
    await files.record(record('a.txt'))
    await files.record(record('a.txt')) // twice is fine
    await files.record(record('b.txt'))
    await files.confirm(['a.txt'])
    expect(await files.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([
      'b.txt',
    ])
    await files.remove('b.txt')
    expect(await files.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([])
  })
})

describe.skipIf(!reachable)('@temenosjs/drizzle/mysql: resource() and columns', () => {
  beforeEach(resetTables)

  it('creates, reads, updates (version and updatedAt), lists with search, soft-deletes', async () => {
    const t1 = testApp(app).as('lib-1')
    const created = await t1.members.post({ email: 'ann@example.com', name: 'Ann' })
    expect(created.status).toBe(201)
    const id = (created.data as { id: number }).id
    expect(created.data).toMatchObject({ name: 'Ann', version: 1 })
    expect((created.data as { createdAt: unknown }).createdAt).toBeInstanceOf(Date)

    expect((await t1.members({ id }).get()).data).toMatchObject({ email: 'ann@example.com' })
    const patched = await t1.members({ id }).patch({ name: 'Anne', version: 1 })
    expect(patched.data).toMatchObject({ name: 'Anne', id })

    await t1.members.post({ email: 'bob@example.com', name: 'Bob' })
    const found = await t1.members.get({ query: { search: 'ANNE' } })
    expect((found.data as { data: unknown[] }).data).toHaveLength(1)
    const all = await t1.members.get({ query: {} })
    expect((all.data as { meta: { total: number } }).meta.total).toBe(2)

    expect((await t1.members({ id }).delete()).status).toBe(204)
    expect((await t1.members({ id }).get()).status).toBe(404)
    const rows = await db.select().from(members).where(notDeleted(members))
    expect(rows).toHaveLength(1)
    expect(await db.select().from(members)).toHaveLength(2) // the row is still there
  })

  it('dates round-trip as UTC whatever the server time zone', async () => {
    const moment = new Date('2026-03-04T05:06:07.123Z')
    await db.insert(members).values({ email: 'z@example.com', name: 'Z', createdAt: moment })
    const [row] = await db.select().from(members)
    expect(row?.createdAt.toISOString()).toBe(moment.toISOString())
  })
})
