import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { Pool } from 'pg'
import {
  audit,
  createApp,
  Database,
  database,
  emit,
  routes,
  runWithContext,
  transaction,
} from 'temenos'
import { testApp } from 'temenos/testing'
import { auditStoreContract } from 'temenos/testing/contracts'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { kysely } from '../src'
import { kyselyTimeout } from '../src/classify'
import { auditStore, filesStore, outboxStore } from '../src/stores'
import {
  app,
  client,
  type DB,
  db,
  LoanCreated,
  reachable,
  resetTables,
  setup,
  teardown,
  URL,
} from './fixtures/library'

if (!reachable) console.warn('Kysely tests skipped: run `docker compose up -d postgres`')
beforeAll(async () => {
  if (reachable) await setup()
})
afterAll(teardown)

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
const count = async (table: 'ky_members' | 'ky_loans') =>
  Number(
    (await db.selectFrom(table).select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow()).n,
  )

describe.skipIf(!reachable)('@temenosjs/kysely: errors', () => {
  beforeEach(resetTables)

  it('a duplicate email: 409 DUPLICATE naming the column, never the value', async () => {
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

  it('classifies unique, foreign key (both ways), not-null and check', async () => {
    const { classify } = await providerOf()
    await db.insertInto('ky_members').values({ email: 'a@example.com', name: 'A' }).execute()
    await db.insertInto('ky_loans').values({ member_id: 1, book_id: 1 }).execute()
    expect(
      classify?.(
        await caught(() =>
          db.insertInto('ky_members').values({ email: 'a@example.com', name: 'B' }).execute(),
        ),
      ),
    ).toEqual({ kind: 'unique', constraint: 'ky_members_email_key', fields: ['email'] })
    expect(
      classify?.(
        await caught(() =>
          db.insertInto('ky_loans').values({ member_id: 9, book_id: 1 }).execute(),
        ),
      ),
    ).toEqual({ kind: 'foreign-key', constraint: 'ky_loans_member_id_fkey', fields: ['member_id'] })
    expect(classify?.(await caught(() => db.deleteFrom('ky_members').execute()))).toEqual({
      kind: 'foreign-key',
      constraint: 'ky_loans_member_id_fkey',
      fields: ['id'],
      referenced: true,
    })
    expect(
      classify?.(
        await caught(() =>
          sql`insert into ky_members (email, name) values (null, 'x')`.execute(db),
        ),
      ),
    ).toEqual({ kind: 'not-null', fields: ['email'] })
    await sql`alter table ky_members add constraint ky_short check (length(name) < 5)`.execute(
      client,
    )
    try {
      expect(
        classify?.(
          await caught(() =>
            sql`insert into ky_members (email, name) values ('z@example.com', 'toolongname')`.execute(
              db,
            ),
          ),
        ),
      ).toEqual({ kind: 'check', constraint: 'ky_short' })
    } finally {
      await sql`alter table ky_members drop constraint ky_short`.execute(client)
    }
  })

  it('answers undefined for anything else, and never throws', async () => {
    const { classify } = await providerOf()
    for (const other of [new Error('boom'), null, undefined, 'x', { code: '42P01' }]) {
      expect(() => classify?.(other)).not.toThrow()
      expect(classify?.(other)).toBeUndefined()
    }
  })
})

describe.skipIf(!reachable)('@temenosjs/kysely: transactions', () => {
  beforeEach(resetTables)

  it('db follows the open transaction, and a throw rolls everything back', async () => {
    const application = app().get('/bad', () =>
      transaction(async () => {
        await db
          .insertInto('ky_members')
          .values({ email: 'gone@example.com', name: 'Gone' })
          .execute()
        throw new Error('rollback')
      }),
    )
    expect((await application.handle(new Request('http://localhost/bad'))).status).toBe(500)
    expect(await count('ky_members')).toBe(0)
  })

  it('a nested transaction is a savepoint: its rollback keeps the outer work', async () => {
    const insert = (email: string) =>
      db.insertInto('ky_members').values({ email, name: 'n' }).execute()
    const application = app().get('/nest', () =>
      transaction(async () => {
        await insert('outer@example.com')
        await transaction(async () => {
          await insert('inner@example.com')
          throw new Error('inner fails')
        }).catch(() => {})
        await transaction(async () => {
          await insert('kept@example.com')
        })
        return 'ok'
      }),
    )
    const res = await application.handle(new Request('http://localhost/nest'))
    expect(res.status, await res.clone().text()).toBe(200)
    expect(
      (await db.selectFrom('ky_members').select('email').execute()).map((m) => m.email).sort(),
    ).toEqual(['kept@example.com', 'outer@example.com'])
  })

  it('ping works, and /ready reports the database', async () => {
    await expect((await providerOf()).ping()).resolves.toBeUndefined()
    expect((await app().handle(new Request('http://localhost/ready'))).status).toBe(200)
  })

  it('a database that is down makes /ready 503', async () => {
    const broken = createApp().use(
      kysely({
        transaction: () => ({ execute: () => Promise.reject(new Error('down')) }),
        getExecutor: () => ({}),
      } as never),
    )
    expect((await broken.handle(new Request('http://localhost/ready'))).status).toBe(503)
  })
})

describe.skipIf(!reachable)('@temenosjs/kysely: cron lock', () => {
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

describe.skipIf(!reachable)('@temenosjs/kysely: outbox', () => {
  beforeEach(resetTables)
  const entry = (id: string) => ({
    id,
    name: 'loan.created',
    payload: { loanId: id },
    requestId: 'req-1',
    userId: 'member-1',
  })
  const store = () => outboxStore(client, 'ky_outbox')
  const rows = async () =>
    (
      await sql<
        Record<string, unknown>
      >`select id, attempts, delivered_at, failed_at, last_error, done from ky_outbox order by id`.execute(
        client,
      )
    ).rows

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
    expect(claims.flat()[0]).toMatchObject({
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
    expect(() => outboxStore(client, 'x"; drop table ky_members; --')).toThrow(
      'not a plain table name',
    )
    expect(() => filesStore(client, 'a b')).toThrow('not a plain table name')
  })
})

describe.skipIf(!reachable)('@temenosjs/kysely: files', () => {
  beforeEach(resetTables)
  it('records pending, confirms, lists the old unkept ones and removes', async () => {
    const files = filesStore(client, 'ky_files')
    const file = {
      key: 'k1',
      size: 5,
      contentType: 'text/plain',
      private: true,
      pii: false,
      owner: { type: 'member', id: '1' },
    }
    await files.record(file)
    await files.record(file)
    await files.record({ ...file, key: 'k2', owner: null })
    const later = () => new Date(Date.now() + 1000)
    expect(await files.pending({ olderThan: later(), limit: 10 })).toEqual(['k1', 'k2'])
    await files.confirm(['k1'])
    await files.confirm([])
    expect(await files.pending({ olderThan: later(), limit: 10 })).toEqual(['k2'])
    expect(await files.pending({ olderThan: new Date(Date.now() - 60_000), limit: 10 })).toEqual([])
    await files.remove('k2')
    expect(await files.pending({ olderThan: later(), limit: 10 })).toEqual([])
  })
})

describe.skipIf(!reachable)('@temenosjs/kysely: pool and timeouts (ADR-132)', () => {
  it('a statement past statement_timeout answers 503 DATABASE_TIMEOUT', async () => {
    const slowPool = new Pool({ connectionString: URL, max: 2, statement_timeout: 100 })
    const slow = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool: slowPool }) }))
    try {
      const application = createApp({
        logger: { level: 'silent' },
        security: { rateLimit: false },
        ops: { metrics: true },
      })
        .use(kysely(slow, { pool: slowPool }))
        .use(
          routes('/slow', { public: true }).get('/', async () => {
            await sql`select pg_sleep(1)`.execute(slow)
            return 'done'
          }),
        )
      const res = await application.handle(new Request('http://localhost/slow'))
      expect(res.status).toBe(503)
      expect(((await res.json()) as { code: string }).code).toBe('DATABASE_TIMEOUT')
      const text = await (await application.handle(new Request('http://localhost/metrics'))).text()
      expect(text).toContain('temenos_db_timeouts_total{kind="statement"} 1')
      expect(text).toContain('temenos_db_pool_max 2')
      expect(text).toContain('temenos_db_pool_waiting 0')
    } finally {
      await slowPool.end()
    }
  })

  it('no free connection in time is a connection timeout; other errors are no timeout', async () => {
    const tiny = new Pool({ connectionString: URL, max: 1, connectionTimeoutMillis: 50 })
    const held = await tiny.connect()
    try {
      const error = await caught(() => tiny.query('select 1'))
      expect(kyselyTimeout(error)).toBe('connection')
      expect(kyselyTimeout({ code: '57014' })).toBe('statement')
      expect(kyselyTimeout({ code: '23505' })).toBeUndefined()
    } finally {
      held.release()
      await tiny.end()
    }
  })
})

// The audit log (ADR-166)
class Rollback extends Error {}
/** Runs `fn` in a transaction, rolled back when asked. */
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

describe.skipIf(!reachable)('@temenosjs/kysely: audit log', () => {
  auditStoreContract('kysely', () => ({
    store: auditStore(client, 'ky_audit'),
    transaction: rollingBack((fn) => client.transaction().execute(fn)),
  }))

  describe('in an app', () => {
    beforeEach(resetTables)
    const rename = (id: number, name: string) =>
      transaction(async () => {
        const before = await db
          .selectFrom('ky_members')
          .selectAll()
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirstOrThrow()
        const after = await db
          .updateTable('ky_members')
          .set({ name })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
        await audit.record('member.renamed', { target: { type: 'member', id }, before, after })
        if (name === 'fails') throw new Error('rolled back')
      })

    it('an entry is kept with its change, and goes when the change is rolled back', async () => {
      const { id } = await db
        .insertInto('ky_members')
        .values({ email: 'ann@example.com', name: 'Ann' })
        .returning('id')
        .executeTakeFirstOrThrow()
      await runWithContext(app(), { user: { id: 'lib-1' }, tenantId: 'acme' }, async () => {
        await rename(id, 'Anna')
        await expect(rename(id, 'fails')).rejects.toThrow('rolled back')
        const { data } = await audit.list({ target: { type: 'member', id } })
        expect(data).toHaveLength(1)
        expect(data[0]).toMatchObject({
          action: 'member.renamed',
          actorId: 'lib-1',
          tenantId: 'acme',
          changes: { name: { from: 'Ann', to: 'Anna' } },
        })
      })
    })
  })

  it('refuses a name that is not a plain table name', () => {
    expect(() => auditStore(client, 'audit; drop table members')).toThrow('not a plain table name')
  })
})
