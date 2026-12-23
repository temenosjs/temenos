// What every ORM plugin on Postgres must do, written once: @temenosjs/typeorm, mikro-orm and sequelize
// run it with their own way to add and count members and loans. The truth is read on a connection
// of the suite's own, so "not visible outside the transaction" is what another client really sees.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import {
  audit,
  createApp,
  Database,
  type DatabaseProvider,
  emit,
  event,
  on,
  routes,
  runWithContext,
  t,
  transaction,
} from '../../src'
import { getProvider, registryOf } from '../../src/plugins/registry'
import { testApp } from '../../src/testing'
import { auditStoreContract } from '../../src/testing/contracts'

export const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'

interface Tables {
  outbox: string
  files: string
  audit: string
}

/** What the suite uses of a node-postgres `Pool`. */
interface Pool {
  // biome-ignore lint/suspicious/noExplicitAny: rows as the driver gives them
  query(text: string): Promise<{ rows: any[] }>
  end(): Promise<void>
}

export interface OrmSuite {
  /** The plugin's name, and the start of the test tables' names. */
  name: string
  prefix: string
  /** A pool of the suite's own, not the ORM's. */
  pool: Pool
  reachable: boolean
  // biome-ignore lint/suspicious/noExplicitAny: each plugin's own type
  plugin(options?: Partial<Tables>): any
  addMember(member: { email: string | null; name: string }): Promise<{ id: number }>
  addLoan(loan: { memberId: number; bookId: number }): Promise<{ id: number }>
  renameMember(id: number, name: string): Promise<unknown>
  removeMembers(): Promise<unknown>
  countMembers(): Promise<number>
  /** A plugin on a second connection whose statements stop after 100 ms, and a query of a second. */
  // biome-ignore lint/suspicious/noExplicitAny: each plugin's own type
  slow(): Promise<{ plugin: any; sleep: () => Promise<unknown>; close: () => Promise<unknown> }>
  close(): Promise<unknown>
}

const caught = (work: () => Promise<unknown>) =>
  work().then(
    () => undefined,
    (e: unknown) => e,
  )

export function ormSuite(orm: OrmSuite) {
  const { name, prefix, pool, reachable } = orm
  const table = (of: string) => `${prefix}_${of}`
  const names = ['loans', 'members', 'outbox', 'files', 'audit'].map(table).join(', ')
  const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))
  const stores = { outbox: table('outbox'), files: table('files'), audit: table('audit') }

  const app = () =>
    createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
      .use(orm.plugin(stores))
      .use(on(LoanCreated, () => {}))
      .use(
        routes('/members', { public: true }).post('/', ({ body }) => orm.addMember(body), {
          body: t.Object({ email: t.String(), name: t.String() }),
        }),
      )
      .use(
        routes('/loans', { public: true }).post(
          '/',
          ({ body }) =>
            transaction(async () => {
              const loan = await orm.addLoan(body)
              emit(LoanCreated, { loanId: String(loan.id) })
              return loan
            }),
          { body: t.Object({ memberId: t.Number(), bookId: t.Number() }) },
        ),
      )
  const post = (path: string, body: unknown) =>
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const providerOf = async (): Promise<DatabaseProvider> => {
    const application = app()
    await application.handle(new Request('http://localhost/none'))
    const provider = getProvider(registryOf(application), Database)
    if (!provider) throw new Error('no Database provider')
    return provider
  }
  /** Members as another client sees them. */
  const seen = async () =>
    (await pool.query(`select email from ${table('members')} order by email`)).rows.map(
      (r) => r.email as string,
    )
  const inApp = <T>(work: () => Promise<T>) => runWithContext(app(), work)
  const add = (email: string) => orm.addMember({ email, name: 'n' })

  if (!reachable) console.warn(`${name} tests skipped: run \`docker compose up -d postgres\``)
  beforeAll(async () => {
    if (!reachable) return
    await pool.query(`drop table if exists ${names}`)
    await pool.query(`
      create table ${table('members')} (id serial primary key, email text not null unique, name text not null);
      create table ${table('loans')} (id serial primary key,
        member_id int not null references ${table('members')}(id), book_id int not null);
      create table ${table('outbox')} (
        id text primary key, name text not null, payload jsonb not null, request_id text, user_id text, tenant_id text,
        created_at timestamptz not null default now(), attempts integer not null default 0,
        next_attempt_at timestamptz not null default now(), locked_until timestamptz,
        delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]');
      create table ${table('files')} (
        key text primary key, size bigint not null, content_type text not null, private boolean not null default true,
        pii boolean not null default false, owner_type text, owner_id text,
        created_at timestamptz not null default now(), confirmed_at timestamptz);
      create table ${table('audit')} (
        id text primary key, action text not null, actor_id text, api_key_id text, target_type text, target_id text,
        changes jsonb, meta jsonb, request_id text, ip text, tenant_id text, created_at timestamptz not null)`)
  })
  afterAll(async () => {
    if (reachable) await pool.query(`drop table if exists ${names}`)
    await orm.close()
    await pool.end()
  })
  beforeEach(async () => {
    if (reachable) await pool.query(`truncate ${names} restart identity cascade`)
  })

  describe.skipIf(!reachable)(`${name}: errors`, () => {
    it('a duplicate email: 409 DUPLICATE, never the value', async () => {
      const application = app()
      const member = { email: 'ann@example.com', name: 'Ann' }
      expect((await application.handle(post('/members', member))).status).toBe(201)
      const res = await application.handle(post('/members', member))
      expect(res.status).toBe(409)
      const text = await res.text()
      expect(JSON.parse(text)).toMatchObject({ code: 'DUPLICATE' })
      expect(text).not.toContain('ann@example.com')
    })

    it('a loan for a member that does not exist: 409 REFERENCE_ERROR', async () => {
      const res = await app().handle(post('/loans', { memberId: 999, bookId: 1 }))
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'REFERENCE_ERROR' })
    })

    it('classifies unique, foreign key (both ways), not-null and check', async () => {
      const { classify } = await providerOf()
      const kind = async (work: () => Promise<unknown>) =>
        classify?.(await caught(() => inApp(work)))
      const { id } = await inApp(() => add('a@example.com'))
      await inApp(() => orm.addLoan({ memberId: id, bookId: 1 }))
      expect(await kind(() => add('a@example.com'))).toEqual({
        kind: 'unique',
        constraint: `${table('members')}_email_key`,
        fields: ['email'],
      })
      const constraint = `${table('loans')}_member_id_fkey`
      expect(await kind(() => orm.addLoan({ memberId: 999, bookId: 1 }))).toEqual({
        kind: 'foreign-key',
        constraint,
        fields: ['member_id'],
      })
      expect(await kind(() => orm.removeMembers())).toEqual({
        kind: 'foreign-key',
        constraint,
        fields: ['id'],
        referenced: true,
      })
      expect(await kind(() => orm.addMember({ email: null, name: 'x' }))).toEqual({
        kind: 'not-null',
        fields: ['email'],
      })
      await pool.query(
        `alter table ${table('members')} add constraint ${table('short')} check (length(name) < 5)`,
      )
      try {
        expect(await kind(() => orm.addMember({ email: 'z', name: 'toolongname' }))).toEqual({
          kind: 'check',
          constraint: table('short'),
        })
      } finally {
        await pool.query(`alter table ${table('members')} drop constraint ${table('short')}`)
      }
    })

    it('answers undefined for anything else, and never throws', async () => {
      const { classify, timeout } = await providerOf()
      for (const other of [new Error('boom'), null, undefined, 'x', { code: '42P01' }]) {
        expect(classify?.(other)).toBeUndefined()
        expect(timeout?.(other)).toBeUndefined()
      }
    })

    it('a statement past its timeout answers 503 DATABASE_TIMEOUT, and /metrics has the pool', async () => {
      const { plugin, sleep, close } = await orm.slow()
      try {
        const application = createApp({
          logger: { level: 'silent' },
          security: { rateLimit: false },
          ops: { metrics: true },
        })
          .use(plugin)
          .use(routes('/slow', { public: true }).get('/', sleep))
        const res = await application.handle(new Request('http://localhost/slow'))
        expect(await res.json()).toMatchObject({ code: 'DATABASE_TIMEOUT' })
        expect(res.status).toBe(503)
        const text = await (
          await application.handle(new Request('http://localhost/metrics'))
        ).text()
        expect(text).toContain('temenos_db_timeouts_total{kind="statement"} 1')
        expect(text).toMatch(/temenos_db_pool_max \d/)
      } finally {
        await close()
      }
    })
  })

  describe.skipIf(!reachable)(`${name}: transactions`, () => {
    it('is seen inside, not outside, and a throw undoes it', async () => {
      const work = inApp(() =>
        transaction(async () => {
          await add('gone@example.com')
          expect(await orm.countMembers()).toBe(1)
          expect(await seen()).toEqual([])
          throw new Error('undo')
        }),
      )
      await expect(work).rejects.toThrow('undo')
      expect(await seen()).toEqual([])
      expect(await inApp(() => orm.countMembers())).toBe(0)
    })

    it('commits, and returns the value', async () => {
      const value = await inApp(() =>
        transaction(async () => {
          await add('kept@example.com')
          return 'done'
        }),
      )
      expect(value).toBe('done')
      expect(await seen()).toEqual(['kept@example.com'])
    })

    it('a nested one is a savepoint: its rollback keeps the outer work', async () => {
      await inApp(() =>
        transaction(async () => {
          await add('outer@example.com')
          await transaction(async () => {
            await add('inner@example.com')
            throw new Error('inner fails')
          }).catch(() => {})
          await transaction(async () => {
            await transaction(() => add('three-deep@example.com'))
          })
          // a failed statement does not end the outer one when it had a savepoint of its own
          await transaction(() => add('outer@example.com')).catch(() => {})
          await add('after@example.com')
        }),
      )
      expect(await seen()).toEqual([
        'after@example.com',
        'outer@example.com',
        'three-deep@example.com',
      ])
    })

    it('two at once do not mix', async () => {
      const one = inApp(() =>
        transaction(async () => {
          await add('one@example.com')
          await Bun.sleep(30)
          expect(await orm.countMembers()).toBe(1)
          throw new Error('undo')
        }),
      )
      const two = inApp(() =>
        transaction(async () => {
          await add('two@example.com')
          await Bun.sleep(30)
          expect(await orm.countMembers()).toBe(1)
        }),
      )
      expect((await Promise.allSettled([one, two])).map((r) => r.status)).toEqual([
        'rejected',
        'fulfilled',
      ])
      expect(await seen()).toEqual(['two@example.com'])
    })

    it("testApp({ database: 'rollback' }) undoes a test, also after a failed request", async () => {
      const tapp = testApp(app(), { database: 'rollback' })
      const send = (email: string) =>
        tapp.request('/members', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, name: 'R' }),
        })
      expect((await send('r@example.com')).status).toBe(201)
      expect((await send('r@example.com')).status).toBe(409)
      expect((await send('s@example.com')).status).toBe(201)
      expect(await orm.countMembers()).toBe(2) // the test body sees it
      expect(await seen()).toEqual([]) // nobody else does
      await tapp.stop()
      expect(await seen()).toEqual([])
    })

    it('/ready reports the database', async () => {
      expect((await app().handle(new Request('http://localhost/ready'))).status).toBe(200)
    })
  })

  describe.skipIf(!reachable)(`${name}: cron lock`, () => {
    it('lets one holder run while another asks, and frees the lock, also after an error', async () => {
      const { tryLock } = await providerOf()
      if (!tryLock) throw new Error('no tryLock')
      const key = `${prefix}-lock`
      const log: string[] = []
      const first = tryLock(key, async () => {
        log.push('first:start')
        await Bun.sleep(150)
        log.push('first:end')
      })
      await Bun.sleep(50)
      expect(await tryLock(key, async () => void log.push('second'))).toBe(false)
      expect(await first).toBe(true)
      await expect(
        tryLock(key, async () => {
          throw new Error('nope')
        }),
      ).rejects.toThrow('nope')
      expect(await tryLock(key, async () => void log.push('third'))).toBe(true)
      expect(log).toEqual(['first:start', 'first:end', 'third'])
    })
  })

  describe.skipIf(!reachable)(`${name}: outbox`, () => {
    const entry = (id: string) => ({
      id,
      name: 'loan.created',
      payload: { loanId: id },
      requestId: 'req-1',
      userId: 'member-1',
    })
    const store = async () => {
      const { outbox } = await providerOf()
      if (!outbox) throw new Error('no outbox')
      return outbox
    }
    const rows = async () =>
      (await pool.query(`select * from ${table('outbox')} order by id`)).rows as Record<
        string,
        unknown
      >[]

    it('stores an event with its data and tenant, and rolls both back together', async () => {
      const application = app()
      const tapp = testApp(application)
      const run = (loanId: string, fails: boolean) =>
        runWithContext(application, { tenantId: 'acme' }, () =>
          transaction(async () => {
            emit(LoanCreated, { loanId })
            if (fails) throw new Error('undo')
          }),
        )
      await run('kept', false)
      await expect(run('dropped', true)).rejects.toThrow('undo')
      await tapp.events.flush()
      const all = await rows()
      expect(all).toHaveLength(1)
      expect(all[0]).toMatchObject({ payload: { loanId: 'kept' }, tenant_id: 'acme' })
      expect(all[0]?.delivered_at).not.toBeNull()
      await tapp.stop()
    })

    it('a rollback test delivers events, stores files and leaves neither behind', async () => {
      const heard: string[] = []
      const application = app().use(on(LoanCreated, ({ loanId }) => void heard.push(loanId)))
      const tapp = testApp(application, { database: 'rollback' })
      const { id } = await add('r@example.com')
      const res = await tapp.request('/loans', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memberId: id, bookId: 1 }),
      })
      expect(res.status).toBe(201)
      await tapp.events.flush()
      expect(heard).toHaveLength(1)
      const files = getProvider(registryOf(application), Database)?.files
      const file = { key: 'k', size: 1, contentType: 'a/b', private: true, pii: false, owner: null }
      await files?.record(file)
      await tapp.stop()
      expect(await rows()).toEqual([])
      expect((await pool.query(`select 1 from ${table('files')}`)).rows).toEqual([])
    })

    it('claims an event once while it is leased, by id and by name', async () => {
      const s = await store()
      await s.write(undefined, entry('a'))
      const claim = () => s.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
      const claims = (await Promise.all([claim(), claim()])).flat()
      expect(claims).toMatchObject([{ ...entry('a'), attempts: 1, done: [], tenantId: null }])
      await s.write(undefined, entry('b'))
      await s.write(undefined, entry('c'))
      await s.write(undefined, { ...entry('d'), name: 'other' })
      const some = await s.claim({
        names: ['loan.created'],
        limit: 5,
        leaseMs: 60_000,
        ids: ['b', 'd'],
      })
      expect(some.map((e) => e.id)).toEqual(['b'])
      expect(await s.claim({ names: [], limit: 5, leaseMs: 1 })).toEqual([])
    })

    it('complete, retry, fail, dead letters and prune', async () => {
      const s = await store()
      for (const id of ['a', 'b', 'c']) await s.write(undefined, entry(id))
      await s.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
      await s.complete('a')
      const retryAt = new Date(Date.now() + 60_000)
      await s.retry('b', { done: ['x'], error: 'smtp down', retryAt })
      await s.fail('c', { done: ['y'], error: 'gave up' })
      expect(await rows()).toMatchObject([
        { last_error: null, delivered_at: expect.any(Date) },
        { last_error: 'smtp down', done: ['x'], delivered_at: null, next_attempt_at: retryAt },
        { last_error: 'gave up', done: ['y'], failed_at: expect.any(Date) },
      ])
      const dead = s.deadLetters
      expect(await dead?.count()).toBe(1)
      expect(await dead?.list({ limit: 10 })).toMatchObject([
        { id: 'c', error: 'gave up', done: ['y'], payload: { loanId: 'c' } },
      ])
      expect(await dead?.retry('nobody')).toBe(false)
      expect(await dead?.discard('nobody')).toBe(false)
      expect(await dead?.retry('c')).toBe(true)
      expect(await dead?.retry('c')).toBe(false)
      expect(await dead?.count()).toBe(0)
      await s.fail('c', { done: [], error: 'gave up' })
      expect(await dead?.discard('c')).toBe(true)
      expect(await s.prune?.({ olderThan: new Date(Date.now() - 60_000), limit: 5 })).toBe(0)
      expect(await s.prune?.({ olderThan: new Date(Date.now() + 60_000), limit: 5 })).toBe(1)
      expect((await rows()).map((r) => r.id)).toEqual(['b'])
    })

    it('refuses a name that is not a plain table name', async () => {
      for (const stores of [
        { outbox: 'x"; drop table books; --' },
        { files: 'a b' },
        { audit: '1a' },
      ])
        await expect(
          runWithContext(createApp().use(orm.plugin(stores)), async () => {}),
        ).rejects.toThrow('is not a plain table name')
    })
  })

  describe.skipIf(!reachable)(`${name}: files`, () => {
    it('records pending, confirms, lists the old unkept ones and removes', async () => {
      const { files } = await providerOf()
      if (!files) throw new Error('no files')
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
      const pending = (ms: number) =>
        files.pending({ olderThan: new Date(Date.now() + ms), limit: 10 })
      expect((await pending(1000)).sort()).toEqual(['k1', 'k2'])
      await files.confirm(['k1'])
      await files.confirm([])
      expect(await pending(1000)).toEqual(['k2'])
      expect(await pending(-60_000)).toEqual([])
      await files.remove('k2')
      expect(await pending(1000)).toEqual([])
    })
  })

  describe.skipIf(!reachable)(`${name}: audit log`, () => {
    class Rollback extends Error {}
    let provider: DatabaseProvider
    beforeAll(async () => {
      provider = await providerOf()
    })
    auditStoreContract(name, () => ({
      store: provider.audit as NonNullable<DatabaseProvider['audit']>,
      transaction: async (fn, rollback) => {
        const work = provider.transaction(async (tx) => {
          await fn(tx)
          if (rollback) throw new Rollback()
        })
        await work.catch((error: unknown) => {
          if (!(error instanceof Rollback)) throw error
        })
      },
    }))

    it('an entry is kept with its change, and goes when the change is rolled back', async () => {
      await runWithContext(app(), { user: { id: 'lib-1' }, tenantId: 'acme' }, async () => {
        const { id } = await add('ann@example.com')
        const rename = (to: string) =>
          transaction(async () => {
            await orm.renameMember(id, to)
            await audit.record('member.renamed', {
              target: { type: 'member', id },
              before: { name: 'n' },
              after: { name: to },
            })
            if (to === 'fails') throw new Error('undo')
          })
        await rename('Anna')
        await expect(rename('fails')).rejects.toThrow('undo')
        const { data } = await audit.list({ target: { type: 'member', id } })
        expect(data).toMatchObject([
          {
            action: 'member.renamed',
            actorId: 'lib-1',
            tenantId: 'acme',
            changes: { name: { from: 'n', to: 'Anna' } },
          },
        ])
      })
      const { rows } = await pool.query(`select name from ${table('members')}`)
      expect(rows).toEqual([{ name: 'Anna' }])
    })
  })
}
