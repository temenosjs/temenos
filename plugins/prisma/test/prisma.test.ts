import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Database, emit, event, on, t, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { prisma } from '../src'
import { prismaTimeout } from '../src/classify'
import { filesStore, outboxStore } from '../src/stores'
import { app, client, db, LoanCreated, raw, reachable, resetTables } from './fixtures/library'

if (!reachable) console.warn('Prisma tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client.$disconnect()
})

const providerOf = async (application = app()) => {
  await application.handle(new Request('http://localhost/none'))
  const provider = getProvider(registryOf(application), Database)
  if (!provider) throw new Error('no Database provider')
  return provider
}

const caught = (work: () => Promise<unknown>) =>
  work().then(
    () => undefined,
    (e: unknown) => e,
  )

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: errors', () => {
  beforeEach(resetTables)
  // Prisma queries are lazy: they run only when awaited
  afterEach(async () => {
    await client.$executeRawUnsafe('alter table members drop constraint if exists short_name')
  })

  it('a duplicate email: 409 DUPLICATE', async () => {
    const t1 = testApp(app()).as('lib-1')
    expect((await t1.members.post({ email: 'ann@example.com', name: 'Ann' })).status).toBe(201)
    const res = await t1.members.post({ email: 'ann@example.com', name: 'Other' })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'DUPLICATE' })
    expect(JSON.stringify(res.error?.value)).not.toContain('ann@example.com')
  })

  it('a loan for a member that does not exist: 409 REFERENCE_ERROR', async () => {
    const res = await testApp(app()).as('lib-1').loans.post({ memberId: 999, bookId: 1 })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'REFERENCE_ERROR' })
  })

  it('classifies what Prisma throws: unique, foreign key (both ways), not-null, check', async () => {
    const { classify } = await providerOf()
    await db.member.create({ data: { email: 'a@example.com', name: 'A' } })
    await db.loan.create({ data: { memberId: 1, bookId: 1 } })

    expect(
      classify?.(
        await caught(() => db.member.create({ data: { email: 'a@example.com', name: 'B' } })),
      ),
    ).toEqual({ kind: 'unique', constraint: 'members_email_key' })
    expect(
      classify?.(await caught(() => db.loan.create({ data: { memberId: 99, bookId: 1 } }))),
    ).toEqual({
      kind: 'foreign-key',
      constraint: 'loans_member_id_fkey',
    })
    expect(classify?.(await caught(() => db.member.delete({ where: { id: 1 } })))).toEqual({
      kind: 'foreign-key',
      constraint: 'loans_member_id_fkey',
      referenced: true,
    })
    // raw SQL comes back as P2010: the database's own code decides
    expect(
      classify?.(
        await caught(() =>
          client.$executeRawUnsafe(
            `insert into members (email, name) values ('a@example.com', 'x')`,
          ),
        ),
      ),
    ).toMatchObject({ kind: 'unique' })
    expect(
      classify?.(
        await caught(() =>
          client.$executeRawUnsafe(`insert into members (email, name) values (null, 'x')`),
        ),
      ),
    ).toEqual({ kind: 'not-null' })
    await client.$executeRawUnsafe(
      `alter table members add constraint short_name check (length(name) < 5)`,
    )
    expect(
      classify?.(
        await caught(() =>
          client.$executeRawUnsafe(
            `insert into members (email, name) values ('z@example.com', 'toolongname')`,
          ),
        ),
      ),
    ).toEqual({ kind: 'check', constraint: 'short_name' })
  })

  it('answers undefined for anything else, and never throws', async () => {
    const { classify } = await providerOf()
    for (const other of [
      new Error('boom'),
      null,
      undefined,
      'x',
      { code: 'P2025' },
      { code: 'P2002', meta: 5 },
    ]) {
      expect(() => classify?.(other)).not.toThrow()
    }
    expect(classify?.(new Error('boom'))).toBeUndefined()
    expect(classify?.({ code: 'P2025', meta: {} })).toBeUndefined()
  })
})

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: transactions', () => {
  beforeEach(resetTables)

  it('db follows the open transaction, and a throw rolls everything back', async () => {
    const application = app()
    const bad = application.get('/bad', () =>
      transaction(async () => {
        await db.member.create({ data: { email: 'gone@example.com', name: 'Gone' } })
        throw new Error('rollback')
      }),
    )
    const res = await bad.handle(new Request('http://localhost/bad'))
    expect(res.status).toBe(500)
    expect(await db.member.count()).toBe(0)
  })

  it('a nested transaction is a savepoint: its rollback keeps the outer work', async () => {
    const application = app().get('/nest', () =>
      transaction(async () => {
        await db.member.create({ data: { email: 'outer@example.com', name: 'Outer' } })
        await transaction(async () => {
          await db.member.create({ data: { email: 'inner@example.com', name: 'Inner' } })
          throw new Error('inner fails')
        }).catch(() => {})
        await transaction(async () => {
          await db.member.create({ data: { email: 'kept@example.com', name: 'Kept' } })
        })
        return 'ok'
      }),
    )
    const nested = await application.handle(new Request('http://localhost/nest'))
    expect(nested.status, await nested.clone().text()).toBe(200)
    expect((await db.member.findMany()).map((m) => m.email).sort()).toEqual([
      'kept@example.com',
      'outer@example.com',
    ])
  })

  it('transaction options reach Prisma: a short timeout ends a slow transaction', async () => {
    const application = (await import('temenos'))
      .createApp()
      .use(prisma(db, { transaction: { timeout: 100 } }))
      .get('/slow', () =>
        transaction(async () => {
          await Bun.sleep(400)
          await db.member.count()
        }),
      )
    expect((await application.handle(new Request('http://localhost/slow'))).status).toBe(500)
  })

  it('ping works, and /ready reports the database', async () => {
    const provider = await providerOf()
    await expect(provider.ping()).resolves.toBeUndefined()
    const res = await app().handle(new Request('http://localhost/ready'))
    expect(res.status).toBe(200)
  })
})

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: cron lock', () => {
  it('lets one holder run while another asks, and frees the lock afterwards', async () => {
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

  it('a throwing run frees its lock, and the error reaches the caller', async () => {
    const { tryLock } = await providerOf()
    if (!tryLock) throw new Error('no tryLock')
    await expect(
      tryLock('boom', async () => {
        throw new Error('nope')
      }),
    ).rejects.toThrow('nope')
    expect(await tryLock('boom', async () => {})).toBe(true)
  })
})

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: outbox', () => {
  beforeEach(resetTables)
  const entry = (id: string) => ({
    id,
    name: 'loan.created',
    payload: { loanId: id },
    requestId: 'req-1',
    userId: 'member-1',
  })
  const store = () => outboxStore(raw, 'outbox_events')
  const rows = () =>
    client.$queryRawUnsafe<Record<string, unknown>[]>(
      'select id, attempts, delivered_at, failed_at, last_error, done from outbox_events order by id',
    )

  it('stores an event with its data in one transaction, and rolls both back together', async () => {
    const application = app()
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
    const tapp = testApp(application)
    await application.handle(new Request('http://localhost/ok'))
    await application.handle(new Request('http://localhost/bad'))
    await tapp.events.flush()
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]?.delivered_at).not.toBeNull()
    await tapp.stop()
  })

  it('claims an event once while it is leased, even from two stores at once', async () => {
    await store().write(undefined, entry('a'))
    const claims = await Promise.all([
      store().claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
      store().claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
    ])
    expect(claims.flat().map((c) => c.id)).toEqual(['a'])
    const [claimed] = claims.flat()
    expect(claimed).toMatchObject({
      attempts: 1,
      payload: { loanId: 'a' },
      done: [],
      requestId: 'req-1',
      userId: 'member-1',
    })
  })

  it('claims by id and only the names asked for', async () => {
    await store().write(undefined, entry('a'))
    await store().write(undefined, entry('b'))
    await store().write(undefined, { ...entry('c'), name: 'other' })
    const some = await store().claim({
      names: ['loan.created'],
      limit: 5,
      leaseMs: 60_000,
      ids: ['b'],
    })
    expect(some.map((s) => s.id)).toEqual(['b'])
    expect(await store().claim({ names: [], limit: 5, leaseMs: 1 })).toEqual([])
  })

  it('complete, retry (remembering who finished) and fail', async () => {
    const s = store()
    for (const id of ['a', 'b', 'c']) await s.write(undefined, entry(id))
    await s.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    await s.complete('a')
    await s.retry('b', { done: ['x'], error: 'smtp down', retryAt: new Date(Date.now() + 60_000) })
    await s.fail('c', { done: ['y'], error: 'gave up' })
    const [a, b, c] = await rows()
    expect(a?.delivered_at).not.toBeNull()
    expect(b).toMatchObject({ last_error: 'smtp down', done: ['x'], delivered_at: null })
    expect(c).toMatchObject({ last_error: 'gave up', done: ['y'] })
    expect(c?.failed_at).not.toBeNull()
    // b is due in a minute, a and c are finished: nothing to claim
    expect(await s.claim({ names: ['loan.created'], limit: 5, leaseMs: 1 })).toEqual([])
    // the dead letter is listed, and tried again with all its tries (ADR-160)
    const dead = s.deadLetters
    expect(await dead?.count()).toBe(1)
    const [letter] = (await dead?.list({ limit: 10 })) ?? []
    expect(letter).toMatchObject({
      id: 'c',
      error: 'gave up',
      done: ['y'],
      payload: { loanId: 'c' },
    })
    expect(Math.abs((letter?.failedAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
    expect(await dead?.retry('nobody')).toBe(false)
    expect(await dead?.discard('nobody')).toBe(false)
    expect(await dead?.retry('c')).toBe(true)
    expect(await dead?.retry('c')).toBe(false)
    expect(await dead?.discard('c')).toBe(false)
    expect(await dead?.count()).toBe(0)
    const redelivered = await s.claim({ names: ['loan.created'], limit: 10, leaseMs: 60_000 })
    expect(redelivered).toMatchObject([{ id: 'c', attempts: 1, done: ['y'] }])
    await s.fail('c', { done: ['y'], error: 'gave up' })
    expect(await dead?.discard('c')).toBe(true)
    expect(await dead?.count()).toBe(0)
  })

  it('prunes delivered events that are old enough, and nothing else', async () => {
    const s = store()
    for (const id of ['a', 'b', 'c', 'd']) await s.write(undefined, entry(id))
    for (const id of ['a', 'b']) await s.complete(id)
    await s.fail('c', { done: [], error: 'gave up' })
    expect(await s.prune?.({ olderThan: new Date(Date.now() - 60_000), limit: 5 })).toBe(0)
    const olderThan = new Date(Date.now() + 60_000)
    expect(await s.prune?.({ olderThan, limit: 1 })).toBe(1)
    expect(await s.prune?.({ olderThan, limit: 5 })).toBe(1)
    expect((await rows()).map((r) => r.id)).toEqual(['c', 'd'])
  })

  it('a table name is checked before it goes into SQL', () => {
    expect(() => outboxStore(raw, 'x"; drop table members; --')).toThrow('not a plain table name')
    expect(() => filesStore(raw, 'a b')).toThrow('not a plain table name')
  })
})

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: files', () => {
  beforeEach(resetTables)
  it('records pending, confirms, lists the old unkept ones and removes', async () => {
    const files = filesStore(raw, 'files')
    const file = {
      key: 'k1',
      size: 5,
      contentType: 'text/plain',
      private: true,
      pii: false,
      owner: { type: 'member', id: '1' },
    }
    await files.record(file)
    await files.record(file) // a second record of the same key is ignored
    await files.record({ ...file, key: 'k2', owner: null })
    expect(await files.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([
      'k1',
      'k2',
    ])
    await files.confirm(['k1'])
    await files.confirm([])
    expect(await files.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([
      'k2',
    ])
    expect(await files.pending({ olderThan: new Date(Date.now() - 60_000), limit: 10 })).toEqual([])
    await files.remove('k2')
    expect(await files.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([])
  })
})
void event
void on
void t

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: timeouts (ADR-132)', () => {
  it('a statement Postgres stopped is a statement timeout; P2024 a connection one', async () => {
    const error = await caught(() =>
      client.$transaction(async (tx) => {
        const raw = tx as unknown as { $executeRawUnsafe(q: string): Promise<unknown> }
        await raw.$executeRawUnsafe('set local statement_timeout = 50')
        await raw.$executeRawUnsafe('select pg_sleep(1)')
      }),
    )
    expect(prismaTimeout(error)).toBe('statement')
    expect(prismaTimeout({ code: 'P2024', meta: {} })).toBe('connection')
    expect(prismaTimeout({ code: 'P2002', meta: {} })).toBeUndefined()
    expect((await providerOf()).timeout).toBe(prismaTimeout)
  })
})
