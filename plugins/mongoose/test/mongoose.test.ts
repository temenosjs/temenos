import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import mongooseLib, { createConnection, mongo, Schema } from 'mongoose'
import { audit, createApp, Database, emit, on, runWithContext, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { auditStoreContract } from 'temenos/testing/contracts'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { mongoose } from '../src'
import { mongooseClassifier, mongooseTimeout } from '../src/classify'
import { auditStore, filesStore, outboxStore } from '../src/stores'
import {
  app,
  db,
  Loan,
  LoanCreated,
  Member,
  raw,
  reachable,
  resetCollections,
  setup,
  teardown,
  URL,
} from './fixtures/library'

if (!reachable) console.warn('Mongoose tests skipped: run `docker compose up -d mongo`')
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
/** Members as another client sees them: the driver, with no session. */
const seen = () => raw().collection('members').countDocuments()
const inApp = <T>(work: () => Promise<T>) => runWithContext(app(), work)
/** Runs `work` in a transaction that is undone. */
const undone = (work: () => Promise<unknown>) =>
  expect(
    inApp(() =>
      transaction(async () => {
        await work()
        throw new Error('undo')
      }),
    ),
  ).rejects.toThrow('undo')
const ann = { email: 'ann@example.com', name: 'Ann' }

describe.skipIf(!reachable)('@temenosjs/mongoose: errors', () => {
  beforeEach(resetCollections)

  it('a duplicate email: 409 DUPLICATE naming the field, never the value', async () => {
    const t1 = testApp(app()).as('lib-1')
    expect((await t1.members.post(ann)).status).toBe(201)
    const res = await t1.members.post(ann)
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({ code: 'DUPLICATE' })
    expect(JSON.stringify(res.error?.value)).not.toContain('ann@example.com')
  })

  it('a document that does not fit its schema, or an id that is none: 400 naming the field', async () => {
    const application = app()
      .get('/long', () => Member.create({ ...ann, name: 'x'.repeat(200) }), { public: true })
      .get('/bad-id', () => Member.findById('not-an-id'), { public: true })
    const get = async (path: string) => {
      const res = await application.handle(new Request(`http://localhost${path}`))
      return [res.status, await res.json()]
    }
    const answer = (field: string) => [
      400,
      expect.objectContaining({ code: 'BAD_REQUEST', message: 'A value is not allowed' }),
      field,
    ]
    expect(await get('/long')).toEqual(answer('name').slice(0, 2))
    expect(await get('/bad-id')).toEqual(answer('_id').slice(0, 2))
  })

  it('classifies duplicates (also of insertMany), missing and wrong values, and a failed validator', async () => {
    await Member.create(ann)
    const unique = { kind: 'unique', constraint: 'email_1', fields: ['email'] } as const
    expect(mongooseClassifier(await caught(() => Member.create(ann)))).toEqual(unique)
    expect(mongooseClassifier(await caught(() => Member.insertMany([ann])))).toMatchObject({
      kind: 'unique',
    })
    const kind = async (doc: object) =>
      mongooseClassifier(await caught(() => Member.create(doc as never)))
    expect(await kind({ email: 'b@example.com' })).toEqual({ kind: 'not-null', fields: ['name'] })
    expect(await kind({ name: 'x'.repeat(200) })).toMatchObject({ kind: 'check' })
    expect(mongooseClassifier(await caught(() => Member.findById('x')))).toEqual({
      kind: 'check',
      fields: ['_id'],
    })
    expect(mongooseClassifier({ code: 121 })).toEqual({ kind: 'check' })
  })

  it('answers undefined for anything else, and never throws', () => {
    for (const other of [new Error('boom'), null, undefined, 'x', { code: 42 }]) {
      expect(mongooseClassifier(other)).toBeUndefined()
      expect(mongooseTimeout(other)).toBeUndefined()
    }
  })
})

describe.skipIf(!reachable)('@temenosjs/mongoose: transactions', () => {
  beforeEach(resetCollections)

  it('every way to write joins the open transaction, and a throw undoes it', async () => {
    const ways: Record<string, () => Promise<unknown>> = {
      create: () => Member.create(ann),
      save: () => new Member(ann).save(),
      insertMany: () => Member.insertMany([ann]),
      insertOne: () => Member.insertOne(ann),
      bulkWrite: () => Member.bulkWrite([{ insertOne: { document: ann } }]),
      bulkSave: () => Member.bulkSave([new Member(ann)]),
      upsert: () => Member.updateOne({ email: ann.email }, ann, { upsert: true }),
      findOneAndUpdate: () =>
        Member.findOneAndUpdate({ email: ann.email }, ann, { upsert: true }).exec(),
      findOneAndReplace: () =>
        Member.findOneAndReplace({ email: ann.email }, ann, { upsert: true }).exec(),
      'connection.bulkWrite': () =>
        db.bulkWrite([{ model: 'Member', name: 'insertOne', document: ann }]),
    }
    for (const [name, work] of Object.entries(ways)) {
      let inside = -1
      let outside = -1
      await undone(async () => {
        await work()
        inside = await Member.countDocuments()
        outside = await seen()
      })
      expect([name, inside, outside, await seen()]).toEqual([name, 1, 0, 0])
    }
  })

  it('every way to change, delete and read does too', async () => {
    const { id } = await Member.create(ann)
    const ways: Record<string, () => Promise<unknown>> = {
      'doc.save': async () => {
        const doc = await Member.findById(id).orFail()
        doc.name = 'New'
        await doc.save()
      },
      'doc.updateOne': async () => (await Member.findById(id).orFail()).updateOne({ name: 'New' }),
      updateMany: () => Member.updateMany({}, { name: 'New' }),
      replaceOne: () => Member.replaceOne({ _id: id }, { ...ann, name: 'New' }),
    }
    for (const [name, work] of Object.entries(ways)) {
      await undone(async () => {
        await work()
        expect([name, (await Member.findById(id).orFail().lean()).name]).toEqual([name, 'New'])
        expect(await Member.distinct('name')).toEqual(['New'])
        expect(await Member.aggregate([{ $project: { _id: 0, name: 1 } }])).toEqual([
          { name: 'New' },
        ])
        const names: string[] = []
        for await (const member of Member.find().cursor()) names.push(member.name)
        expect(names).toEqual(['New'])
        expect(await Member.exists({ name: 'New' })).not.toBeNull()
      })
      expect([name, (await Member.findById(id).orFail()).name]).toEqual([name, 'Ann'])
    }
    for (const remove of [
      () => Member.deleteMany(),
      () => Member.findByIdAndDelete(id).exec(),
      async () => (await Member.findById(id).orFail()).deleteOne(),
    ]) {
      await undone(async () => {
        await remove()
        expect(await Member.countDocuments()).toBe(0)
      })
      expect(await seen()).toBe(1)
    }
  })

  it('populate reads what the transaction wrote', async () => {
    await undone(async () => {
      const member = await Member.create(ann)
      await Loan.create({ memberId: member.id, bookId: 'b', member: member._id })
      const loan = await Loan.findOne().populate<{ member: { name: string } }>('member').orFail()
      expect(loan.member.name).toBe('Ann')
    })
  })

  it('commits what the callback did, and returns its value', async () => {
    expect(
      await inApp(() =>
        transaction(async () => {
          await Member.create(ann)
          return 'done'
        }),
      ),
    ).toBe('done')
    expect(await seen()).toBe(1)
  })

  it('a nested transaction() joins the outer one (no savepoints in MongoDB)', async () => {
    await undone(async () => {
      await Member.create(ann)
      await transaction(() => Member.create({ ...ann, email: 'inner@example.com' }))
      expect(await Member.countDocuments()).toBe(2)
    })
    expect(await seen()).toBe(0)
  })

  it('two at once do not mix', async () => {
    const run = (email: string, fails: boolean) =>
      inApp(() =>
        transaction(async () => {
          await Member.create({ email, name: 'n' })
          await Bun.sleep(30)
          expect(await Member.countDocuments()).toBe(1)
          if (fails) throw new Error('undo')
        }),
      )
    const results = await Promise.allSettled([run('a@example.com', true), run('b@x.com', false)])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled'])
    expect((await Member.find()).map((m) => m.email)).toEqual(['b@x.com'])
  })

  it("a session named by hand, and Mongoose's own transaction, are left alone", async () => {
    await undone(async () => {
      await db.transaction(async () => {
        await Member.create(ann) // its own transaction, which commits
      })
      const session = await db.startSession()
      expect(await Member.countDocuments({}, { session })).toBe(1)
      await session.endSession()
    })
    expect(await seen()).toBe(1)
  })

  it('another connection of the same Mongoose is not in it', async () => {
    const other = createConnection(URL, { dbName: 'temenos_mongoose_other' })
    const Note = other.model('Note', new Schema({ text: String }))
    await Note.init()
    try {
      await undone(async () => {
        await Member.create(ann)
        await Note.create({ text: 'stays' })
      })
      expect(await Note.countDocuments()).toBe(1)
      expect(await seen()).toBe(0)
    } finally {
      await other.dropDatabase()
      await other.close()
    }
  })

  it('testApp rollback mode undoes a request', async () => {
    const t1 = testApp(app(), { database: 'rollback' })
    expect((await t1.as('lib-1').members.post(ann)).status).toBe(201)
    expect(await Member.countDocuments()).toBe(1) // the test body sees it
    expect(await seen()).toBe(0) // nobody else does
    await t1.stop()
    expect(await seen()).toBe(0)
  })

  it('a rollback test delivers events, stores files and leaves neither behind', async () => {
    const heard: string[] = []
    const application = app().use(on(LoanCreated, ({ loanId }) => void heard.push(loanId)))
    const t1 = testApp(application, { database: 'rollback' })
    expect((await t1.as('m-1').loans.post({ memberId: 'm-1', bookId: 'b' })).status).toBe(201)
    await t1.events.flush()
    expect(heard).toHaveLength(1)
    const files = getProvider(registryOf(application), Database)?.files
    const file = { key: 'k', size: 1, contentType: 'a/b', private: true, pii: false, owner: null }
    await files?.record(file)
    await t1.stop()
    for (const name of ['loans', 'outbox', 'files'])
      expect([name, await raw().collection(name).countDocuments()]).toEqual([name, 0])
  })

  it('ping works, and /ready reports the database', async () => {
    await expect((await providerOf()).ping()).resolves.toBeUndefined()
    expect((await app().handle(new Request('http://localhost/ready'))).status).toBe(200)
  })
})

describe.skipIf(!reachable)('@temenosjs/mongoose: start', () => {
  const quiet = () => createApp({ logger: { level: 'silent' } })

  it('works with the default connection and models made with mongoose.model()', async () => {
    const own = new mongooseLib.Mongoose()
    const Note = own.model('Note', new Schema({ text: { type: String, unique: true } }))
    void own.connect(URL, { dbName: 'temenos_mongoose_other' })
    const application = quiet().use(mongoose(own.connection as never))
    try {
      await runWithContext(application, async () => {
        // the unique index is there at once, because the start waited for it
        await Note.create({ text: 'a' })
        await expect(Note.create({ text: 'a' })).rejects.toThrow('E11000')
        await transaction(async () => {
          await Note.create({ text: 'b' })
          throw new Error('undo')
        }).catch(() => {})
        expect(await Note.countDocuments()).toBe(1)
        // a model made after the plugin joins as well
        const Late = own.model('Late', new Schema({ text: String }))
        await Late.init()
        await transaction(async () => {
          await Late.create({ text: 'b' })
          throw new Error('undo')
        }).catch(() => {})
        expect(await Late.countDocuments()).toBe(0)
      })
    } finally {
      await own.connection.dropDatabase()
      await own.disconnect()
    }
  })

  it('says so when the connection was never opened, or cannot be', async () => {
    const start = (connection: ReturnType<typeof createConnection>) =>
      runWithContext(quiet().use(mongoose(connection)), async () => {})
    await expect(start(createConnection())).rejects.toThrow('was never opened')
    const down = createConnection('mongodb://127.0.0.1:1', { serverSelectionTimeoutMS: 100 })
    await expect(start(down)).rejects.toThrow('ECONNREFUSED')
    await Bun.sleep(150)
    await expect(start(down)).rejects.toThrow('ECONNREFUSED')
  })
})

describe.skipIf(!reachable)('@temenosjs/mongoose: cron lock', () => {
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

describe.skipIf(!reachable)('@temenosjs/mongoose: outbox', () => {
  beforeEach(resetCollections)
  const entry = (id: string) => ({
    id,
    name: 'loan.created',
    payload: { loanId: id },
    requestId: 'req-1',
    userId: 'member-1',
  })
  const store = () => outboxStore(raw, 'outbox')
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
    expect(() => outboxStore(raw, 'x$y')).toThrow('not a plain collection name')
    expect(() => filesStore(raw, 'a b')).toThrow('not a plain collection name')
  })
})

describe.skipIf(!reachable)('@temenosjs/mongoose: files', () => {
  beforeEach(resetCollections)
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

describe.skipIf(!reachable)('@temenosjs/mongoose: timeouts (ADR-132)', () => {
  it('an operation past maxTimeMS is a statement timeout', async () => {
    // a document for $where to run on: an empty collection finishes at once, within any limit
    const slow = raw().collection('timeouts')
    await slow.deleteMany({})
    await slow.insertOne({ n: 1 })
    const error = await caught(() =>
      slow.find({ $where: 'sleep(200) || true' }).maxTimeMS(10).toArray(),
    )
    expect(mongooseTimeout(error)).toBe('statement')
    expect(mongooseTimeout({ name: 'MongoWaitQueueTimeoutError' })).toBe('connection')
    expect(mongooseTimeout({ code: 11000 })).toBeUndefined()
    expect((await providerOf()).timeout).toBe(mongooseTimeout)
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

describe.skipIf(!reachable)('@temenosjs/mongoose: audit log', () => {
  auditStoreContract('mongoose', () => ({
    store: auditStore(raw, 'audit'),
    transaction: rollingBack((fn) =>
      raw().client.withSession((s) => s.withTransaction(() => fn(s))),
    ),
  }))

  it('an entry is kept with its change, and goes when the change is rolled back', async () => {
    const { id } = await Loan.create({ memberId: 'm-1', bookId: 'b-1' })
    const pass = (memberId: string) =>
      transaction(async () => {
        const before = await Loan.findById(id).orFail().lean()
        const after = await Loan.findByIdAndUpdate(id, { memberId }, { returnDocument: 'after' })
          .orFail()
          .lean()
        await audit.record('loan.passed-on', { target: { type: 'loan', id }, before, after })
        if (memberId === 'fails') throw new Error('rolled back')
      })
    await runWithContext(app(), { user: { id: 'lib-1' } }, async () => {
      await pass('m-2')
      await expect(pass('fails')).rejects.toThrow('rolled back')
      const { data } = await audit.list({ target: { type: 'loan', id } })
      expect(data).toHaveLength(1)
      expect(data[0]?.changes).toEqual({ memberId: { from: 'm-1', to: 'm-2' } })
    })
  })

  it('stores an ObjectId as its text, and a list of entries all or none', async () => {
    const memberId = new mongo.ObjectId()
    await runWithContext(app(), async () => {
      await audit.record('loan.created', { after: { memberId }, meta: { by: memberId } })
      const [entry] = (await audit.list({ action: 'loan.created' })).data
      expect(entry?.changes).toEqual({ memberId: { to: memberId.toHexString() } })
      expect(entry?.meta).toEqual({ by: memberId.toHexString() })
    })
    const store = auditStore(raw, 'audit')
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
