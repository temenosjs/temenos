import { describe, expect, it } from 'bun:test'
import { createApp, Database, database, definePlugin, transaction } from '../src'
import { runWithContext } from '../src/context'
import { activeTransaction } from '../src/database/database'
import { TemenosConfigError } from '../src/errors/config-error'

/** A fake database provider that records what it was asked to do. */
function fakeDatabase(client: object = {}, { sameHandle = false } = {}) {
  const log: string[] = []
  let next = 0
  const plugin = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client,
        async transaction(fn, outer) {
          const id = ++next
          const tx = sameHandle && outer ? outer : { id, outer }
          log.push(outer ? `savepoint ${id} in ${(outer as { id: number }).id}` : `begin ${id}`)
          try {
            const result = await fn(tx)
            log.push(`commit ${id}`)
            return result
          } catch (error) {
            log.push(`rollback ${id}`)
            throw error
          }
        },
        ping: async () => {},
      }),
  })
  return { log, plugin: plugin(), client }
}

/** Runs `body` inside a request of `app` and returns what it returned (or the error it threw). */
async function inRequest<T>(
  setup: (app: ReturnType<typeof createApp>) => ReturnType<typeof createApp>,
  body: () => Promise<T>,
): Promise<{ value?: T; error?: unknown }> {
  const outcome: { value?: T; error?: unknown } = {}
  const app = setup(createApp()).get('/run', async () => {
    try {
      outcome.value = await body()
    } catch (error) {
      outcome.error = error
    }
    return 'ok'
  })
  await app.handle(new Request('http://localhost/run'))
  return outcome
}

describe('transaction()', () => {
  it('commits and returns what the callback returns', async () => {
    const db = fakeDatabase()
    const { value } = await inRequest(
      (app) => app.use(db.plugin),
      () => transaction(async () => 42),
    )
    expect(value).toBe(42)
    expect(db.log).toEqual(['begin 1', 'commit 1'])
  })

  it('accepts a callback that is not async', async () => {
    const db = fakeDatabase()
    const { value } = await inRequest(
      (app) => app.use(db.plugin),
      () => transaction(() => 'done'),
    )
    expect(value).toBe('done')
  })

  it('makes the transaction the open one only while the callback runs', async () => {
    const db = fakeDatabase()
    const seen: unknown[] = []
    await inRequest(
      (app) => app.use(db.plugin),
      async () => {
        seen.push(activeTransaction(db.client))
        await transaction(async () => {
          await Bun.sleep(1)
          seen.push((activeTransaction(db.client) as { id: number }).id)
        })
        seen.push(activeTransaction(db.client))
      },
    )
    expect(seen).toEqual([undefined, 1, undefined])
  })

  it('rolls back and rethrows when the callback throws', async () => {
    const db = fakeDatabase()
    const failure = new Error('no copies left')
    const { error } = await inRequest(
      (app) => app.use(db.plugin),
      () =>
        transaction(async () => {
          throw failure
        }),
    )
    expect(error).toBe(failure)
    expect(db.log).toEqual(['begin 1', 'rollback 1'])
  })

  it('nests as a savepoint inside the open transaction', async () => {
    const db = fakeDatabase()
    await inRequest(
      (app) => app.use(db.plugin),
      () =>
        transaction(async () => {
          await transaction(async () => {
            expect((activeTransaction(db.client) as { id: number }).id).toBe(2)
          })
          expect((activeTransaction(db.client) as { id: number }).id).toBe(1)
        }),
    )
    expect(db.log).toEqual(['begin 1', 'savepoint 2 in 1', 'commit 2', 'commit 1'])
  })

  it('an inner failure rolls back only the savepoint when the outer one catches it', async () => {
    const db = fakeDatabase()
    const { value } = await inRequest(
      (app) => app.use(db.plugin),
      () =>
        transaction(async () => {
          await transaction(async () => {
            throw new Error('fine is already paid')
          }).catch(() => undefined)
          return 'outer carried on'
        }),
    )
    expect(value).toBe('outer carried on')
    expect(db.log).toEqual(['begin 1', 'savepoint 2 in 1', 'rollback 2', 'commit 1'])
  })

  it('nested transactions started at the same time run one after another', async () => {
    const db = fakeDatabase()
    await inRequest(
      (app) => app.use(db.plugin),
      () =>
        transaction(() =>
          Promise.allSettled([
            transaction(() => Bun.sleep(10)),
            transaction(async () => {
              throw new Error('second fails')
            }),
            transaction(() => Bun.sleep(1)),
          ]),
        ),
    )
    expect(db.log).toEqual([
      'begin 1',
      'savepoint 2 in 1',
      'commit 2',
      'savepoint 3 in 1',
      'rollback 3',
      'savepoint 4 in 1',
      'commit 4',
      'commit 1',
    ])
  })

  it('works with a provider given the database() wrapper: db inside uses the transaction', async () => {
    const raw = { name: 'client' }
    const db = database(raw)
    const fake = fakeDatabase(db)
    const { value } = await inRequest(
      (app) => app.use(fake.plugin),
      () => transaction(async () => (db as unknown as { id?: number }).id),
    )
    expect(value).toBe(1)
  })

  it('two apps use their own database', async () => {
    const first = fakeDatabase()
    const second = fakeDatabase()
    await inRequest(
      (app) => app.use(first.plugin),
      () => transaction(async () => 1),
    )
    await inRequest(
      (app) => app.use(second.plugin),
      () => transaction(async () => 2),
    )
    expect(first.log).toEqual(['begin 1', 'commit 1'])
    expect(second.log).toEqual(['begin 1', 'commit 1'])
  })

  it('nests three deep on a provider whose savepoints keep the outer handle, and siblings take turns', async () => {
    const db = fakeDatabase({}, { sameHandle: true }) // Prisma, Kysely and MongoDB do this
    const { value } = await inRequest(
      (app) => app.use(db.plugin),
      () =>
        transaction(() =>
          transaction(() =>
            Promise.all([transaction(() => Bun.sleep(5)), transaction(() => 'deep')]),
          ),
        ),
    )
    expect(value).toEqual([undefined, 'deep'])
    expect(db.log).toEqual([
      'begin 1',
      'savepoint 2 in 1',
      'savepoint 3 in 1',
      'commit 3',
      'savepoint 4 in 1',
      'commit 4',
      'commit 2',
      'commit 1',
    ])
  })

  it('outside a request it fails and says where to call it', async () => {
    await expect(transaction(async () => 1)).rejects.toThrow(
      /transaction\(\) was called outside a request or job run/,
    )
  })

  it('in a context of no app it fails and says so', async () => {
    await expect(
      runWithContext({ requestId: 'r' }, () => transaction(async () => 1)),
    ).rejects.toThrow(/belongs to no app/)
  })

  it('without a database plugin it fails and names the plugin to add', async () => {
    const { error } = await inRequest(
      (app) => app,
      () => transaction(async () => 1),
    )
    expect(error).toBeInstanceOf(TemenosConfigError)
    expect((error as Error).message).toContain('app.use(drizzle(db))')
  })
})
