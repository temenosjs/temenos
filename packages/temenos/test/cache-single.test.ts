// ADR-191: callers that miss a key at the same moment share one computation.
import { describe, expect, it } from 'bun:test'
import {
  Cache,
  type CacheProvider,
  cache,
  createApp,
  Database,
  definePlugin,
  memoryCache,
  runWithContext,
  transaction,
} from '../src'

const appWith = (provider: CacheProvider = memoryCache()) =>
  createApp({ logger: { level: 'silent' } })
    .use(
      definePlugin({
        name: 'test-cache',
        provides: Cache,
        setup: ({ provide }) => provide(Cache, provider),
      })(),
    )
    .use(
      definePlugin({
        name: 'fake-db',
        provides: Database,
        setup: ({ provide }) =>
          provide(Database, {
            client: {},
            transaction: async (fn) => fn({}),
            ping: async () => {},
          }),
      })(),
    )

const each = (n: number) => Array.from({ length: n }, (_, i) => i)

describe('cache.wrap() with callers at the same moment', () => {
  it('computes once, and again after the value is deleted', async () => {
    const app = appWith()
    let n = 0
    const books = () =>
      runWithContext(app, () =>
        cache.wrap('books', async () => {
          await Bun.sleep(20)
          return { n: ++n }
        }),
      )
    expect(await Promise.all(each(50).map(books))).toEqual(each(50).map(() => ({ n: 1 })))
    await runWithContext(app, () => cache.delete('books'))
    expect(await books()).toEqual({ n: 2 })
  })

  it('keys and apps do not share', async () => {
    let n = 0
    const wrap = (app: object, key: string) =>
      runWithContext(app as never, () => cache.wrap(key, async () => ++n))
    const [one, two] = [appWith(), appWith()]
    await Promise.all([wrap(one, 'a'), wrap(one, 'b'), wrap(two, 'a')])
    expect(n).toBe(3)
  })

  it('an error reaches every caller, is not kept, and undefined is shared but not stored', async () => {
    const app = appWith()
    let n = 0
    const failing = () =>
      runWithContext(app, () =>
        cache.wrap('x', async () => {
          n++
          await Bun.sleep(5)
          throw new Error('the catalogue is away')
        }),
      ).catch((e: Error) => e.message)
    expect(new Set(await Promise.all(each(5).map(failing)))).toEqual(
      new Set(['the catalogue is away']),
    )
    expect(n).toBe(1)
    const none = () => runWithContext(app, () => cache.wrap('x', async () => void n++))
    expect(await Promise.all([none(), none()])).toEqual([undefined, undefined])
    expect(n).toBe(2)
    await none()
    expect(n).toBe(3)
  })

  it('a value deleted while it is computed is neither given to later callers nor stored', async () => {
    const provider = memoryCache()
    const app = appWith(provider)
    let title = 'old'
    const read = () =>
      runWithContext(app, () =>
        cache.wrap('book', async () => {
          const found = title
          await Bun.sleep(20)
          return found
        }),
      )
    const before = read()
    await Bun.sleep(5)
    title = 'new'
    await runWithContext(app, () => cache.delete('book'))
    expect(await read()).toBe('new')
    expect(await before).toBe('old')
    expect(await provider.get('book')).toBe('new')
  })

  it('inside transaction() each computes its own: waiting there could empty the pool', async () => {
    const app = appWith()
    let n = 0
    const wrap = () =>
      cache.wrap('t', async () => {
        await Bun.sleep(5)
        return ++n
      })
    await Promise.all([
      runWithContext(app, () => transaction(wrap)),
      runWithContext(app, () => transaction(wrap)),
    ])
    expect(n).toBe(2)
  })

  it('works when the cache is down', async () => {
    const down = async () => {
      throw new Error('down')
    }
    const app = appWith({ get: down, set: down, delete: down })
    let n = 0
    const wrap = () => runWithContext(app, () => cache.wrap('k', async () => ({ n: ++n })))
    expect(await Promise.all([wrap(), wrap()])).toEqual([{ n: 1 }, { n: 1 }])
  })
})
