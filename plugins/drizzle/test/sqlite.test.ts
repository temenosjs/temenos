import { describe, expect, it } from 'bun:test'
import { count, eq, sql } from 'drizzle-orm'
import { createApp, Database, emit, event, job, on, queue, t, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle } from '../src/sqlite'
import { notDeleted } from '../src/sqlite/columns'
import { KINDS, loans, makeSqlite, members, outboxEvents } from './fixtures/sqlite'

const providerOf = async (
  app: Parameters<typeof registryOf>[0] & { handle(r: Request): unknown },
) => {
  await app.handle(new Request('http://localhost/none'))
  const provider = getProvider(registryOf(app), Database)
  if (!provider) throw new Error('no Database provider')
  return provider
}

describe.each(KINDS)('@temenosjs/drizzle/sqlite on %s', (kind) => {
  const concurrent = kind !== 'bun-memory' // one connection: transactions run one at a time
  const total = async (db: Awaited<ReturnType<typeof makeSqlite>>['db']) =>
    Number((await db.select({ n: count() }).from(members))[0]?.n)

  it('a duplicate email: 409 DUPLICATE naming the field, never the value', async () => {
    const { app } = await makeSqlite(kind)
    const handle = testApp(app)
    const t1 = handle.as('lib-1')
    expect((await t1.members.post({ email: 'ann@example.com', name: 'Ann' })).status).toBe(201)
    const res = await t1.members.post({ email: 'ann@example.com', name: 'Other' })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'DUPLICATE', field: 'email' })
    expect(JSON.stringify(res.error?.value)).not.toContain('ann@example.com')
    await handle.stop()
  })

  it('a loan for a member that does not exist: 409 REFERENCE_ERROR (foreign keys are on)', async () => {
    const { app } = await makeSqlite(kind)
    const handle = testApp(app)
    const res = await handle.as('lib-1').loans.post({ memberId: 999, bookId: 1 })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'REFERENCE_ERROR' })
    await handle.stop()
  })

  it('classifies unique, not-null and foreign-key errors; leaves other errors alone', async () => {
    const { app, db } = await makeSqlite(kind)
    const { classify } = await providerOf(app)
    const caught = async (work: () => PromiseLike<unknown>) => {
      try {
        await work()
      } catch (error) {
        return error
      }
    }
    await db.insert(members).values({ email: 'a@example.com', name: 'A' })
    expect(
      classify?.(
        await caught(() => db.insert(members).values({ email: 'a@example.com', name: 'B' })),
      ),
    ).toEqual({ kind: 'unique', fields: ['email'] })
    expect(
      classify?.(
        await caught(() => db.insert(members).values({ email: null as never, name: 'B' })),
      ),
    ).toEqual({ kind: 'not-null', fields: ['email'] })
    expect(
      classify?.(await caught(() => db.insert(loans).values({ memberId: 9, bookId: 1 }))),
    ).toEqual({
      kind: 'foreign-key',
    })
    expect(classify?.(new Error('boom'))).toBeUndefined()
    expect(
      classify?.(await caught(() => Promise.resolve(db.run(sql`select * from nope`)))),
    ).toBeUndefined()
  })

  it('commits, rolls back on a throw, and nested transactions use savepoints', async () => {
    const { app, db } = await makeSqlite(kind)
    const provider = await providerOf(app)
    await provider.transaction(async (tx) => {
      await (tx as typeof db).insert(members).values({ email: 'a@example.com', name: 'A' })
    })
    expect(await total(db)).toBe(1)
    await provider
      .transaction(async (tx) => {
        await (tx as typeof db).insert(members).values({ email: 'x@example.com', name: 'X' })
        throw new Error('whole transaction')
      })
      .catch(() => undefined)
    expect(await total(db)).toBe(1)

    await provider.transaction(async (tx) => {
      await provider
        .transaction(async (inner) => {
          await (inner as typeof db).insert(members).values({ email: 'b@example.com', name: 'B' })
          throw new Error('inner')
        }, tx)
        .catch(() => undefined)
      await (tx as typeof db).insert(members).values({ email: 'c@example.com', name: 'C' })
    })
    const emails = (await db.select().from(members)).map((m) => m.email).sort()
    expect(emails).toEqual(['a@example.com', 'c@example.com']) // b went with its savepoint
  })

  // bun-memory has one connection, so there is nothing to take turns over: the test is not declared
  // for it (a skipped test fails CI, scripts/check-skips.ts)
  if (concurrent)
    it('transactions take turns, a plain write during one fails at once, and a read still works', async () => {
      const { app, db } = await makeSqlite(kind)
      const provider = await providerOf(app)
      const log: string[] = []
      const first = provider
        .transaction(async (tx) => {
          await (tx as typeof db).insert(members).values({ email: 'in-tx@example.com', name: 'T' })
          log.push('first:in')
          await Bun.sleep(120)
          log.push('first:out')
          throw new Error('roll back')
        })
        .catch(() => undefined)
      await Bun.sleep(30)
      // queued behind the first, not started inside it
      const second = provider.transaction(async (tx) => {
        log.push('second:in')
        await (tx as typeof db).insert(members).values({ email: 'second@example.com', name: 'S' })
      })
      // a plain write now needs the lock the first transaction holds: SQLite says busy, immediately
      const started = Date.now()
      const busy = await db
        .insert(members)
        .values({ email: 'outside@example.com', name: 'O' })
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      expect(busy).toBeDefined()
      expect(Date.now() - started).toBeLessThan(100)
      expect(await total(db)).toBe(0) // reads are fine, and see nothing uncommitted
      await Promise.all([first, second])
      expect(log).toEqual(['first:in', 'first:out', 'second:in'])
      expect((await db.select().from(members)).map((m) => m.email)).toEqual(['second@example.com'])
    })

  it('testApp rollback mode undoes a request', async () => {
    const { app, db } = await makeSqlite(kind)
    const t1 = testApp(app, { database: 'rollback' })
    expect((await t1.as('lib-1').members.post({ email: 'r@example.com', name: 'R' })).status).toBe(
      201,
    )
    await t1.stop()
    expect(await total(db)).toBe(0)
  })

  it('has no cron lock, and says so by leaving tryLock out', async () => {
    const { app } = await makeSqlite(kind)
    expect((await providerOf(app)).tryLock).toBeUndefined()
  })

  it('stores, claims, retries, completes and fails outbox entries', async () => {
    const { app } = await makeSqlite(kind)
    const { outbox } = await providerOf(app)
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

  it('a job added inside a transaction is stored with the data and queued after the commit (ADR-154)', async () => {
    const { db, raw } = await makeSqlite(kind)
    const welcome = job('send-welcome', async (_p: { email: string }) => {})
    const jobApp = createApp()
      .use(drizzle(db, { outbox: outboxEvents }))
      .use(welcome)
      .get('/ok', () =>
        transaction(async () => {
          await db.insert(members).values({ email: 'kept@example.com', name: 'K' })
          await queue.add(welcome, { email: 'kept@example.com' })
          return 'ok'
        }),
      )
      .get('/bad', () =>
        transaction(async () => {
          await db.insert(members).values({ email: 'dropped@example.com', name: 'D' })
          await queue.add(welcome, { email: 'dropped@example.com' })
          throw new Error('rollback')
        }),
      )
    const tapp = testApp(jobApp)
    await jobApp.handle(new Request('http://localhost/ok'))
    // queued by the time transaction() returned: a test needs no flush
    expect(tapp.queue.scheduled('send-welcome').map((j) => j.payload)).toEqual([
      { email: 'kept@example.com' },
    ])
    await tapp.events.flush()
    await jobApp.handle(new Request('http://localhost/bad'))
    await tapp.events.flush()
    expect(tapp.queue.all).toHaveLength(1)
    const stored = (await raw.all(sql`select name, delivered_at from sq_outbox`)) as {
      name: string
      delivered_at: number | null
    }[]
    expect(stored).toHaveLength(1)
    expect(stored[0]?.name).toBe('temenos.job')
    expect(stored[0]?.delivered_at).not.toBeNull()
    await tapp.stop()
  })

  it('stores an event with its data in one transaction, and rolls both back together', async () => {
    const { db, raw } = await makeSqlite(kind)
    const Created = event('member.created', t.Object({ email: t.String() }))
    const seen: string[] = []
    const eventApp = createApp()
      .use(drizzle(db, { outbox: outboxEvents }))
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
    // On a local file a plain write fails with SQLITE_BUSY while another transaction is open, so the
    // delivery of /ok's event (which marks it delivered) must finish before /bad opens its own.
    await tapp.events.flush()
    await eventApp.handle(new Request('http://localhost/bad'))
    await tapp.events.flush()
    expect(seen).toEqual(['kept@example.com'])
    const stored = (await raw.all(
      sql`select delivered_at, json_valid(payload) ok from sq_outbox`,
    )) as {
      delivered_at: number | null
      ok: number
    }[]
    expect(stored).toHaveLength(1)
    expect(stored[0]?.delivered_at).not.toBeNull()
    expect(stored[0]?.ok).toBe(1)
    await tapp.stop()
  })

  it('records files, confirms them, and lists unconfirmed ones', async () => {
    const { app } = await makeSqlite(kind)
    const { files } = await providerOf(app)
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
    await files.record(record('a.txt'))
    await files.record(record('b.txt'))
    await files.confirm(['a.txt'])
    const later = new Date(Date.now() + 1000)
    expect(await files.pending({ olderThan: later, limit: 10 })).toEqual(['b.txt'])
    await files.remove('b.txt')
    expect(await files.pending({ olderThan: later, limit: 10 })).toEqual([])
  })

  it('resource(): create, read, update, search, list and soft-delete', async () => {
    const { app, db } = await makeSqlite(kind)
    const handle = testApp(app)
    const t1 = handle.as('lib-1')
    const created = await t1.members.post({ email: 'ann@example.com', name: 'Ann' })
    expect(created.status).toBe(201)
    const id = (created.data as { id: number }).id
    expect(created.data).toMatchObject({ name: 'Ann', version: 1 })
    expect((created.data as { createdAt: unknown }).createdAt).toBeInstanceOf(Date)
    expect((await t1.members({ id }).get()).data).toMatchObject({ email: 'ann@example.com' })
    expect((await t1.members({ id }).patch({ name: 'Anne', version: 1 })).data).toMatchObject({
      name: 'Anne',
      id,
    })
    await t1.members.post({ email: 'bob@example.com', name: 'Bob' })
    const found = await t1.members.get({ query: { search: 'ANNE' } })
    expect((found.data as { data: unknown[] }).data).toHaveLength(1)
    expect(
      ((await t1.members.get({ query: {} })).data as { meta: { total: number } }).meta.total,
    ).toBe(2)
    expect((await t1.members({ id }).delete()).status).toBe(204)
    expect((await t1.members({ id }).get()).status).toBe(404)
    expect(await db.select().from(members).where(notDeleted(members))).toHaveLength(1)
    expect(await db.select().from(members)).toHaveLength(2)
    await handle.stop()
  })

  it('dates round-trip to the millisecond', async () => {
    const { db } = await makeSqlite(kind)
    const moment = new Date('2026-03-04T05:06:07.123Z')
    await db.insert(members).values({ email: 'z@example.com', name: 'Z', createdAt: moment })
    const [row] = await db.select().from(members).where(eq(members.email, 'z@example.com'))
    expect(row?.createdAt.toISOString()).toBe(moment.toISOString())
  })
})
