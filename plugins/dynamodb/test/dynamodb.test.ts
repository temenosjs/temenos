import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb'
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocument,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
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
} from 'temenos'
import { testApp } from 'temenos/testing'
import { auditStoreContract } from 'temenos/testing/contracts'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { conditionFailed, dynamodb, temenosTable } from '../src'
import { dynamodbClassifier, dynamodbTimeout } from '../src/classify'
import {
  createTables,
  db,
  dropTables,
  outside,
  reachable,
  settings,
  stored,
} from './fixtures/library'

const Joined = event('member.joined', t.Object({ id: t.String() }))
const app = (options = { table: 'dy_temenos' }) =>
  createApp({ logger: { level: 'silent' }, security: { rateLimit: false } }).use(
    dynamodb(db, options),
  )
const inApp = <T>(work: () => Promise<T>) => runWithContext(app(), work)
const providerOf = async (application = app()): Promise<DatabaseProvider> => {
  await application.handle(new Request('http://localhost/none'))
  const provider = getProvider(registryOf(application), Database)
  if (!provider) throw new Error('no Database provider')
  return provider
}
let last = 0
const newId = () => `m${String(++last).padStart(4, '0')}`
const put = (id: string, more: object = {}) =>
  db.send(
    new PutCommand({
      TableName: 'dy_members',
      Item: { id, name: 'Ann' },
      ConditionExpression: 'attribute_not_exists(id)',
      ...more,
    }),
  )
const get = async (id: string) =>
  (await outside.send(new GetCommand({ TableName: 'dy_members', Key: { id } }))).Item
const caught = (work: () => Promise<unknown>) =>
  work().then(
    () => undefined,
    (e: unknown) => e,
  )

if (!reachable)
  console.warn('@temenosjs/dynamodb tests skipped: run `docker compose up -d dynamodb`')
beforeAll(async () => {
  if (reachable) await createTables()
})
afterAll(async () => {
  if (reachable) await dropTables()
})

describe.skipIf(!reachable)('@temenosjs/dynamodb: transactions', () => {
  it('writes everything at the end, and nothing when it throws', async () => {
    const [a, b, c] = [newId(), newId(), newId()]
    const value = await inApp(() =>
      transaction(async () => {
        await put(a)
        await put(b)
        expect(await get(a)).toBeUndefined()
        return 'done'
      }),
    )
    expect(value).toBe('done')
    expect(await get(a)).toEqual({ id: a, name: 'Ann' })
    expect(await get(b)).toBeDefined()
    const failing = inApp(() =>
      transaction(async () => {
        await put(c)
        throw new Error('undo')
      }),
    )
    await expect(failing).rejects.toThrow('undo')
    expect(await get(c)).toBeUndefined()
  })

  it('one condition that is not met undoes all of it', async () => {
    const [taken, other] = [newId(), newId()]
    await put(taken)
    const error = await caught(() =>
      inApp(() =>
        transaction(async () => {
          await put(other)
          await put(taken)
        }),
      ),
    )
    expect(conditionFailed(error)).toBe(true)
    expect(dynamodbClassifier(error)).toEqual({ kind: 'unique' })
    expect(await get(other)).toBeUndefined()
  })

  it('a nested one that fails takes only its own writes away', async () => {
    const [a, b, c, d] = [newId(), newId(), newId(), newId()]
    await inApp(() =>
      transaction(async () => {
        await put(a)
        await transaction(async () => {
          await put(b)
          throw new Error('inner')
        }).catch(() => {})
        await transaction(() => transaction(() => put(c)))
        await put(d)
      }),
    )
    expect(await Promise.all([a, b, c, d].map(async (id) => Boolean(await get(id))))).toEqual([
      true,
      false,
      true,
      true,
    ])
  })

  it('two at once do not mix, and writes after it are their own', async () => {
    const [a, b, c] = [newId(), newId(), newId()]
    const one = inApp(() =>
      transaction(async () => {
        await put(a)
        await Bun.sleep(20)
        throw new Error('undo')
      }),
    )
    const two = inApp(async () => {
      await transaction(async () => {
        await put(b)
        await Bun.sleep(20)
      })
      await put(c)
      expect(await get(c)).toBeDefined()
    })
    await expect(one).rejects.toThrow('undo')
    await two
    expect(await get(a)).toBeUndefined()
    expect(await get(b)).toBeDefined()
  })

  it('update, delete, batches, transactions of your own and DynamoDBDocument take part', async () => {
    const [a, b, c, d, e] = [newId(), newId(), newId(), newId(), newId()]
    await put(a)
    await put(b)
    const document = DynamoDBDocument.from(new DynamoDBClient(settings))
    await inApp(() =>
      transaction(async () => {
        await db.send(
          new UpdateCommand({
            TableName: 'dy_members',
            Key: { id: a },
            UpdateExpression: 'set #n = :n',
            ExpressionAttributeNames: { '#n': 'name' },
            ExpressionAttributeValues: { ':n': 'New' },
            ReturnConsumedCapacity: 'TOTAL',
          }),
        )
        await db.send(new DeleteCommand({ TableName: 'dy_members', Key: { id: b } }))
        const batch = { dy_members: [{ PutRequest: { Item: { id: c } } }] }
        expect(await db.send(new BatchWriteCommand({ RequestItems: batch }))).toMatchObject({
          UnprocessedItems: {},
        })
        await db.send(
          new TransactWriteCommand({
            TransactItems: [{ Put: { TableName: 'dy_members', Item: { id: d } } }],
          }),
        )
        db.send(new PutCommand({ TableName: 'dy_members', Item: { id: e } }), (error) => {
          expect(error).toBeNull()
        })
        expect(await get(a)).toMatchObject({ name: 'Ann' })
        expect(await get(d)).toBeUndefined()
      }),
    )
    expect(await get(a)).toEqual({ id: a, name: 'New' })
    expect(await get(b)).toBeUndefined()
    for (const id of [c, d, e]) expect(await get(id)).toEqual({ id })

    const f = newId()
    await runWithContext(createApp().use(dynamodb(document)), () =>
      transaction(async () => {
        await document.put({ TableName: 'dy_members', Item: { id: f } })
        expect(await get(f)).toBeUndefined()
      }),
    )
    expect(await get(f)).toBeDefined()
  })

  it('says what cannot work inside: values back, other commands, more than 100 writes', async () => {
    const inside = (work: () => Promise<unknown>) => inApp(() => transaction(work))
    const id = newId()
    await expect(inside(() => put(id, { ReturnValues: 'ALL_OLD' }))).rejects.toThrow('ReturnValues')
    const plain = new PutItemCommand({ TableName: 'dy_members', Item: { id: { S: id } } })
    await expect(inside(() => db.send(plain))).rejects.toThrow('PutItemCommand cannot take part')
    const many = async () => {
      for (let i = 0; i < 101; i++) await put(newId())
    }
    await expect(inside(many)).rejects.toThrow('101 writes')
    expect(await get(id)).toBeUndefined()
  })

  it('transactions on one item wait for each other', async () => {
    const id = newId()
    await put(id, { Item: { id, n: 0 } })
    const add = () =>
      inApp(() =>
        transaction(() =>
          db.send(
            new UpdateCommand({
              TableName: 'dy_members',
              Key: { id },
              UpdateExpression: 'add n :one',
              ExpressionAttributeValues: { ':one': 1 },
            }),
          ),
        ),
      )
    await Promise.all(Array.from({ length: 10 }, add))
    expect(await get(id)).toEqual({ id, n: 10 })
  })

  it('tries again when an item is in use, and gives up with a timeout', async () => {
    const busy = Object.assign(new Error('busy'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'None' }, { Code: 'TransactionConflict' }],
    })
    let sent = 0
    const client = {
      send: async (command: unknown) => {
        if (command instanceof TransactWriteCommand && ++sent < 3) throw busy
      },
    } as unknown as DynamoDBDocumentClient
    const run = () =>
      runWithContext(createApp({ logger: { level: 'silent' } }).use(dynamodb(client)), () =>
        transaction(() => client.send(new PutCommand({ TableName: 'x', Item: {} }))),
      )
    await run()
    expect(sent).toBe(3)
    sent = -10
    await expect(run()).rejects.toThrow('busy')
    expect(sent).toBe(-4)
    expect(dynamodbTimeout(busy)).toBe('statement')
    expect(dynamodbClassifier(busy)).toBeUndefined()
  })
})

describe.skipIf(!reachable)('@temenosjs/dynamodb: errors', () => {
  const answer = async (work: () => Promise<unknown>) => {
    const application = app().use(routes('/do', { public: true }).post('/', work))
    const res = await application.handle(new Request('http://localhost/do', { method: 'POST' }))
    return [res.status, ((await res.json()) as { code: string }).code]
  }

  it('an item that is there already: 409, alone and in a transaction', async () => {
    const id = newId()
    await put(id)
    expect(await answer(() => put(id))).toEqual([409, 'DUPLICATE'])
    expect(await answer(() => transaction(() => put(id)))).toEqual([409, 'DUPLICATE'])
  })

  it('a check on an item that is not there: 409 REFERENCE_ERROR', async () => {
    const lend = () =>
      db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              ConditionCheck: {
                TableName: 'dy_members',
                Key: { id: 'nobody' },
                ConditionExpression: 'attribute_exists(id)',
              },
            },
            { Put: { TableName: 'dy_loans', Item: { id: newId() } } },
          ],
        }),
      )
    expect(await answer(lend)).toEqual([409, 'REFERENCE_ERROR'])
    expect(await answer(() => transaction(lend))).toEqual([409, 'REFERENCE_ERROR'])
    expect(await stored('dy_loans')).toEqual([])
  })

  it('any other condition is for the app to tell', async () => {
    const id = newId()
    await put(id)
    const guarded = () => put(id, { ConditionExpression: 'attribute_exists(passport)' })
    const error = await caught(guarded)
    expect(conditionFailed(error)).toBe(true)
    expect(dynamodbClassifier(error)).toBeUndefined()
    expect(conditionFailed(new Error('x'))).toBe(false)
  })

  it('answers undefined for anything else, and never throws', () => {
    for (const other of [
      new Error('boom'),
      null,
      undefined,
      'x',
      { name: 'ValidationException' },
    ]) {
      expect(dynamodbClassifier(other)).toBeUndefined()
      expect(dynamodbTimeout(other)).toBeUndefined()
    }
    expect(dynamodbTimeout({ name: 'ThrottlingException' })).toBe('statement')
  })

  it('no answer in time is a timeout', async () => {
    const silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    const slow = new DynamoDBClient({
      ...settings,
      endpoint: `http://127.0.0.1:${silent.port}`,
      maxAttempts: 1,
      requestHandler: { requestTimeout: 100, throwOnRequestTimeout: true },
    })
    const error = await caught(() => slow.send(new PutItemCommand({ TableName: 'x', Item: {} })))
    expect(dynamodbTimeout(error)).toBe('connection')
    silent.stop(true)
  })

  it('names a table that does not exist at the start, and /ready reports the database', async () => {
    const missing = createApp({ logger: { level: 'silent' } }).use(
      dynamodb(db, { table: 'dy_nothing' }),
    )
    await expect(runWithContext(missing, async () => {})).rejects.toThrow("table 'dy_nothing'")
    const res = await app().handle(new Request('http://localhost/ready'))
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).toContain('dynamodb')
  })

  it('testApp refuses a rollback test, and says what to do', async () => {
    const application = app().use(routes('/loans', { public: true }).get('/', () => []))
    const tapp = testApp(application, { database: 'rollback' })
    await expect(tapp.ready()).rejects.toThrow('DynamoDB Local')
    await tapp.stop().catch(() => {})
  })
})

describe.skipIf(!reachable)('@temenosjs/dynamodb: cron lock', () => {
  it('lets one holder run while another asks, and frees the lock, also after an error', async () => {
    const { tryLock } = await providerOf()
    if (!tryLock) throw new Error('no lock')
    const key = `k-${newId()}`
    let second: boolean | undefined
    expect(
      await tryLock(key, async () => {
        second = await tryLock(key, async () => {})
      }),
    ).toBe(true)
    expect(second).toBe(false)
    await expect(
      tryLock(key, async () => {
        throw new Error('job failed')
      }),
    ).rejects.toThrow('job failed')
    expect(await tryLock(key, async () => {})).toBe(true)
  })

  it('takes over from an instance that died', async () => {
    const { tryLock } = await providerOf()
    const Item = { pk: 'lock#dead', sk: 'lock', owner: 'x', until: Date.now() - 1 }
    await outside.send(new PutCommand({ TableName: 'dy_temenos', Item }))
    expect(await tryLock?.('dead', async () => {})).toBe(true)
  })
})

describe.skipIf(!reachable)('@temenosjs/dynamodb: outbox', () => {
  const entry = (id: string) => ({
    id,
    name: 'loan.created',
    payload: { loanId: id },
    requestId: null,
    userId: null,
    tenantId: null,
  })
  const events = async () =>
    (await stored('dy_temenos')).filter((item) => String(item.pk).startsWith('event#'))
  const store = async () => {
    for (const { pk, sk } of await events())
      await outside.send(new DeleteCommand({ TableName: 'dy_temenos', Key: { pk, sk } }))
    const { outbox } = await providerOf()
    if (!outbox) throw new Error('no outbox')
    return outbox
  }

  it('stores an event with its data, delivers it, and drops both together', async () => {
    await store()
    const heard: unknown[] = []
    const application = app().use(on(Joined, ({ id }) => void heard.push(id)))
    const tapp = testApp(application)
    const run = (id: string, fail: boolean) =>
      runWithContext(application, { tenantId: 'acme' }, () =>
        transaction(async () => {
          await put(id)
          emit(Joined, { id })
          if (fail) throw new Error('undo')
        }),
      )
    const [kept, dropped] = [newId(), newId()]
    await run(kept, false)
    await expect(run(dropped, true)).rejects.toThrow('undo')
    await tapp.events.flush()
    expect(heard).toEqual([kept])
    expect(await events()).toMatchObject([{ tenantId: 'acme', pk1: 'events#delivered' }])
    await tapp.stop()
  })

  it('claims an event once while it is leased, by id and by name', async () => {
    const s = await store()
    await s.write(undefined, entry('a'))
    const claim = () => s.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    const claims = (await Promise.all([claim(), claim()])).flat()
    expect(claims).toEqual([{ ...entry('a'), attempts: 1, done: [] }])
    await s.write(undefined, entry('b'))
    await s.write(undefined, entry('c'))
    await s.write(undefined, { ...entry('d'), name: 'other' })
    const some = await s.claim({
      names: ['loan.created'],
      limit: 5,
      leaseMs: 1,
      ids: ['b', 'd', 'nothing'],
    })
    expect(some.map((e) => e.id)).toEqual(['b'])
    expect(await s.claim({ names: [], limit: 5, leaseMs: 1 })).toEqual([])
    await Bun.sleep(5)
    // the lease of `b` is over
    expect((await claim()).map((e) => [e.id, e.attempts]).sort()).toEqual([
      ['b', 2],
      ['c', 1],
    ])
  })

  it('claims no more than asked, over many events', async () => {
    const s = await store()
    for (let i = 0; i < 60; i++) await s.write(undefined, entry(`e${i}`))
    const claim = (limit: number) => s.claim({ names: ['loan.created'], limit, leaseMs: 60_000 })
    expect(await claim(7)).toHaveLength(7)
    expect(await claim(100)).toHaveLength(53)
  })

  it('complete, retry, fail, dead letters and prune', async () => {
    const s = await store()
    for (const id of ['a', 'b', 'c']) await s.write(undefined, entry(id))
    await s.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 })
    await s.complete('a')
    await s.complete('nothing')
    const retryAt = new Date(Date.now() + 60_000)
    await s.retry('b', { done: ['x'], error: 'smtp down', retryAt })
    await s.fail('c', { done: ['y'], error: 'gave up' })
    expect(await events()).toMatchObject([
      { lastError: null, pk1: 'events#delivered' },
      { lastError: 'smtp down', done: '["x"]', pk1: 'events#pending', sk1: retryAt.toISOString() },
      { lastError: 'gave up', pk1: 'events#failed' },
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
    expect((await events()).map((r) => r.id)).toEqual(['b'])
  })
})

describe.skipIf(!reachable)('@temenosjs/dynamodb: files', () => {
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
    await files.confirm(['k1', 'nothing'])
    await files.confirm([])
    expect(await pending(1000)).toEqual(['k2'])
    expect(await pending(-60_000)).toEqual([])
    await files.remove('k2')
    expect(await pending(1000)).toEqual([])
  })
})

describe.skipIf(!reachable)('@temenosjs/dynamodb: audit log', () => {
  class Rollback extends Error {}
  let provider: DatabaseProvider
  beforeAll(async () => {
    provider = await providerOf()
  })
  auditStoreContract('@temenosjs/dynamodb', () => ({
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

  it('an entry is kept with its change, and goes when the change does', async () => {
    const id = newId()
    await runWithContext(app(), { user: { id: 'lib-1' }, tenantId: 'acme' }, async () => {
      const join = (fails: boolean) =>
        transaction(async () => {
          await put(fails ? newId() : id)
          await audit.record('member.joined', { target: { type: 'member', id } })
          if (fails) throw new Error('undo')
        })
      await join(false)
      await expect(join(true)).rejects.toThrow('undo')
      const { data } = await audit.list({ target: { type: 'member', id } })
      expect(data).toMatchObject([{ action: 'member.joined', actorId: 'lib-1' }])
    })
  })
})

it.skipIf(!reachable)('works without a table: transactions and errors, no stores', async () => {
  const provider = await providerOf(app({} as never))
  expect(provider.outbox).toBeUndefined()
  expect(provider.tryLock).toBeUndefined()
  const id = newId()
  await runWithContext(app({} as never), () => transaction(() => put(id)))
  expect(await get(id)).toBeDefined()
})

it.skipIf(!reachable)('temenosTable() is what CreateTableCommand takes', async () => {
  const { TableDescription } = await outside.send(new CreateTableCommand(temenosTable('dy_again')))
  expect(TableDescription?.GlobalSecondaryIndexes).toHaveLength(2)
  await outside.send(new DeleteTableCommand({ TableName: 'dy_again' }))
})
