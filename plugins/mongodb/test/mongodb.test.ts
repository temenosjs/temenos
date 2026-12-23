import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { ObjectId } from 'mongodb'
import { audit, Database, emit, runWithContext, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { auditStoreContract } from 'temenos/testing/contracts'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { mongoDatabase } from '../src'
import { mongoClassifier, mongoTimeout } from '../src/classify'
import { auditStore, filesStore, outboxStore } from '../src/stores'
import {
  app,
  client,
  db,
  LoanCreated,
  loans,
  members,
  reachable,
  resetCollections,
  setup,
  teardown,
} from './fixtures/library'

if (!reachable) console.warn('MongoDB tests skipped: run `docker compose up -d mongo`')
beforeAll(async () => {
  if (reachable) await setup()
})
afterAll(teardown)

const raw = () => client.db('temenos_mongo_test')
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

describe.skipIf(!reachable)('@temenosjs/mongodb: errors', () => {
  beforeEach(resetCollections)

  it('a duplicate email: 409 DUPLICATE naming the field, never the value', async () => {
    const t1 = testApp(app()).as('lib-1')
    expect((await t1.members.post({ email: 'ann@example.com', name: 'Ann' })).status).toBe(201)
    const res = await t1.members.post({ email: 'ann@example.com', name: 'Other' })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'DUPLICATE' })
    expect(JSON.stringify(res.error?.value)).not.toContain('ann@example.com')
  })

  it('classifies a duplicate key with its index and fields, and a failed validator as check', async () => {
    await members.insertOne({ email: 'a@example.com', name: 'A' })
    expect(
      mongoClassifier(await caught(() => members.insertOne({ email: 'a@example.com', name: 'B' }))),
    ).toEqual({ kind: 'unique', constraint: 'email_1', fields: ['email'] })
    await raw().command({
      collMod: 'loans',
      validator: { $jsonSchema: { required: ['memberId'] } },
      validationAction: 'error',
    })
    try {
      expect(
        mongoClassifier(await caught(() => loans.insertOne({ bookId: 'b' } as never))),
      ).toEqual({ kind: 'check' })
    } finally {
      await raw().command({ collMod: 'loans', validator: {}, validationLevel: 'off' })
    }
  })

  it('answers undefined for anything else, and never throws', () => {
    for (const other of [new Error('boom'), null, undefined, 'x', { code: 42 }]) {
      expect(() => mongoClassifier(other)).not.toThrow()
      expect(mongoClassifier(other)).toBeUndefined()
    }
  })
})

describe.skipIf(!reachable)('@temenosjs/mongodb: transactions', () => {
  beforeEach(resetCollections)

  it('collections made at the top of a file follow the open transaction, and a throw rolls back', async () => {
    const application = app().get('/bad', () =>
      transaction(async () => {
        await members.insertOne({ email: 'gone@example.com', name: 'Gone' })
        expect(await members.countDocuments()).toBe(1) // visible inside
        // not visible to a connection outside the transaction
        expect(await raw().collection('members').countDocuments()).toBe(0)
        throw new Error('rollback')
      }),
    )
    expect((await application.handle(new Request('http://localhost/bad'))).status).toBe(500)
    expect(await members.countDocuments()).toBe(0)
  })

  it('commits what the callback did, and returns its value', async () => {
    const application = app().get('/ok', () =>
      transaction(async () => {
        await members.insertOne({ email: 'kept@example.com', name: 'Kept' })
        return 'done'
      }),
    )
    const res = await application.handle(new Request('http://localhost/ok'))
    expect(await res.text()).toBe('done')
    expect(await members.countDocuments()).toBe(1)
  })

  it('joins calls that pass `session: undefined`, as Better Auth and other libraries do', async () => {
    const noSession = { session: undefined } as object
    const work = () =>
      transaction(async () => {
        await members.insertOne({ email: 'a@example.com', name: 'A' }, noSession)
        expect(await members.countDocuments({}, noSession)).toBe(1)
        throw new Error('undo')
      })
    await expect(runWithContext(app(), work)).rejects.toThrow('undo')
    expect(await members.countDocuments()).toBe(0)
  })

  it('a nested transaction() joins the outer one (no savepoints in MongoDB)', async () => {
    const application = app().get('/nest', () =>
      transaction(async () => {
        await members.insertOne({ email: 'outer@example.com', name: 'o' })
        await transaction(async () => {
          await members.insertOne({ email: 'inner@example.com', name: 'i' })
        })
        throw new Error('outer fails')
      }),
    )
    await application.handle(new Request('http://localhost/nest'))
    expect(await members.countDocuments()).toBe(0)
  })

  it('find, aggregate and command inside a transaction use it too', async () => {
    const application = app().get('/read', () =>
      transaction(async () => {
        await members.insertMany([
          { email: 'a@example.com', name: 'A' },
          { email: 'b@example.com', name: 'B' },
        ])
        const found = await members.find().sort({ email: 1 }).toArray()
        const grouped = await members.aggregate([{ $count: 'n' }]).toArray()
        const stats = await db.command({ ping: 1 })
        expect(found.map((m) => m.email)).toEqual(['a@example.com', 'b@example.com'])
        expect(grouped).toEqual([{ n: 2 }])
        expect(stats.ok).toBe(1)
        throw new Error('undo')
      }),
    )
    await application.handle(new Request('http://localhost/read'))
    expect(await members.countDocuments()).toBe(0)
  })

  it('outside transaction() the wrapper behaves like the plain Db', async () => {
    await members.insertOne({ email: 'plain@example.com', name: 'P' })
    expect(await raw().collection('members').countDocuments()).toBe(1)
    expect(mongoDatabase(db)).toBe(db)
  })

  it('testApp rollback mode undoes a request', async () => {
    const t1 = testApp(app(), { database: 'rollback' })
    expect((await t1.as('lib-1').members.post({ email: 'r@example.com', name: 'R' })).status).toBe(
      201,
    )
    expect(await members.countDocuments()).toBe(1) // the test body sees it
    expect(await raw().collection('members').countDocuments()).toBe(0) // nobody else does
    await t1.stop()
    expect(await members.countDocuments()).toBe(0)
  })

  it('ping works, and /ready reports the database', async () => {
    await expect((await providerOf()).ping()).resolves.toBeUndefined()
    expect((await app().handle(new Request('http://localhost/ready'))).status).toBe(200)
  })
})

describe.skipIf(!reachable)('@temenosjs/mongodb: cron lock', () => {
  beforeEach(resetCollections)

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

  it('takes over a lock whose holder died (expired)', async () => {
    const { tryLock } = await providerOf()
    if (!tryLock) throw new Error('no tryLock')
    await raw()
      .collection('temenos_locks')
      .insertOne({ _id: 'dead' as never, token: 'x', expiresAt: new Date(Date.now() - 1000) })
    expect(await tryLock('dead', async () => {})).toBe(true)
  })
})

describe.skipIf(!reachable)('@temenosjs/mongodb: outbox', () => {
  beforeEach(resetCollections)
  const entry = (id: string) => ({
    id,
    name: 'loan.created',
    payload: { loanId: id },
    requestId: 'req-1',
    userId: 'member-1',
  })
  const store = () => outboxStore(raw(), 'outbox')
  const docs = () => raw().collection('outbox').find().sort({ _id: 1 }).toArray()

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
    const all = await docs()
    expect(all).toHaveLength(1)
    expect(all[0]?.deliveredAt).not.toBeNull()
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
    const [a, b, c] = await docs()
    expect(a?.deliveredAt).not.toBeNull()
    expect(b).toMatchObject({ lastError: 'smtp down', done: ['x'], deliveredAt: null })
    expect(c).toMatchObject({ lastError: 'gave up', done: ['y'] })
    expect(c?.failedAt).not.toBeNull()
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
    expect((await docs()).map((r) => String(r._id))).toEqual(['c', 'd'])
  })

  it('a collection name is checked', () => {
    expect(() => outboxStore(raw(), 'x$y')).toThrow('not a plain collection name')
    expect(() => filesStore(raw(), 'a b')).toThrow('not a plain collection name')
  })
})

describe.skipIf(!reachable)('@temenosjs/mongodb: files', () => {
  beforeEach(resetCollections)
  it('records pending, confirms, lists the old unkept ones and removes', async () => {
    const files = filesStore(raw(), 'files')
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

describe.skipIf(!reachable)('@temenosjs/mongodb: timeouts (ADR-132)', () => {
  it('an operation past maxTimeMS is a statement timeout', async () => {
    // a document for $where to run on: an empty collection finishes at once, within any limit
    const slow = raw().collection('timeouts')
    await slow.deleteMany({})
    await slow.insertOne({ n: 1 })
    const error = await caught(() =>
      slow.find({ $where: 'sleep(200) || true' }).maxTimeMS(10).toArray(),
    )
    expect(mongoTimeout(error)).toBe('statement')
    expect(mongoTimeout({ name: 'MongoWaitQueueTimeoutError' })).toBe('connection')
    expect(mongoTimeout({ code: 11000 })).toBeUndefined()
    expect((await providerOf()).timeout).toBe(mongoTimeout)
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

describe.skipIf(!reachable)('@temenosjs/mongodb: audit log', () => {
  auditStoreContract('mongodb', () => ({
    store: auditStore(raw(), 'audit'),
    transaction: rollingBack((fn) => client.withSession((s) => s.withTransaction(() => fn(s)))),
  }))

  it('an entry is kept with its change, and goes when the change is rolled back', async () => {
    const bookId = String(new ObjectId())
    const { insertedId: _id } = await loans.insertOne({ memberId: 'm-1', bookId })
    const pass = (memberId: string) =>
      transaction(async () => {
        const before = await loans.findOne({ _id })
        const after = await loans.findOneAndUpdate(
          { _id },
          { $set: { memberId } },
          { returnDocument: 'after' },
        )
        await audit.record('loan.passed-on', {
          target: { type: 'loan', id: String(_id) },
          before,
          after,
        })
        if (memberId === 'fails') throw new Error('rolled back')
      })
    await runWithContext(app(), { user: { id: 'lib-1' } }, async () => {
      await pass('m-2')
      await expect(pass('fails')).rejects.toThrow('rolled back')
      const { data } = await audit.list({ target: { type: 'loan', id: String(_id) } })
      expect(data).toHaveLength(1)
      // `_id` is the same on both sides, so it is not a change
      expect(data[0]?.changes).toEqual({ memberId: { from: 'm-1', to: 'm-2' } })
    })
  })

  it('stores an ObjectId as its text, and a list of entries all or none', async () => {
    const memberId = new ObjectId()
    await runWithContext(app(), async () => {
      await audit.record('loan.created', { after: { memberId }, meta: { by: memberId } })
      const [entry] = (await audit.list({ action: 'loan.created' })).data
      expect(entry?.changes).toEqual({ memberId: { to: memberId.toHexString() } })
      expect(entry?.meta).toEqual({ by: memberId.toHexString() })
    })
    const store = auditStore(raw(), 'audit')
    const one = { ...(await store.list(undefined, {}, 1))[0], action: 'twice' } as never
    const other = { ...(one as object), id: Bun.randomUUIDv7() } as never
    // the second one's id is taken, so the first one must not stay either
    await expect(store.write(undefined, [other, one])).rejects.toThrow('E11000')
    expect(await store.list(undefined, { action: 'twice' }, 10)).toEqual([])
  })

  it('creates its indexes at start', async () => {
    await app().handle(new Request('http://localhost/ready'))
    const names = (await raw().collection('audit').indexes()).map((index) => index.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'temenos_target',
        'temenos_actor',
        'temenos_tenant',
        'temenos_created',
      ]),
    )
  })
})
