import { afterEach, describe, expect, it, jest } from 'bun:test'
import { createApp, routes } from '../src'
import { sharedDeadlines } from '../src/elysia/shared-deadlines'

const app = createApp({ logger: { level: 'silent' }, security: { rateLimit: false } }).use(
  routes('/books', { public: true })
    .get('/never', () => new Promise(() => {}))
    .get('/later', async () => {
      await Promise.resolve()
      return 'here'
    })
    .get('/short', () => new Promise(() => {}), { timeout: '2s' }),
)
const get = (path: string) => app.handle(new Request(`http://localhost${path}`))

afterEach(() => {
  jest.useRealTimers()
})

describe('the default deadline of 30 seconds', () => {
  it('each request gets its own', async () => {
    jest.useFakeTimers()
    const answers: string[] = []
    const send = (name: string, path: string) =>
      void Promise.resolve(get(path)).then((r) => answers.push(`${name} ${r.status}`))
    const pass = async (ms: number) => {
      jest.advanceTimersByTime(ms)
      for (let i = 0; i < 50; i++) await Promise.resolve()
    }
    send('first', '/books/never')
    send('quick', '/books/later')
    send('short', '/books/short')
    await pass(0)
    await pass(10_000)
    expect(answers).toEqual(['quick 200', 'short 408'])
    send('second', '/books/never')
    await pass(0)
    await pass(19_900)
    expect(answers).toHaveLength(2)
    await pass(200)
    expect(answers).toEqual(['quick 200', 'short 408', 'first 408'])
    await pass(9_700)
    expect(answers).toHaveLength(3)
    await pass(300)
    expect(answers).toEqual(['quick 200', 'short 408', 'first 408', 'second 408'])
  })
})

describe('deadlines that share one timer', () => {
  it('each is up in its own time, and one that left is not', () => {
    jest.useFakeTimers()
    const { join, leave } = sharedDeadlines()
    const late: string[] = []
    const add = (name: string) => {
      const one = { start: Date.now(), ms: 1000, fire: () => void late.push(name) }
      join(one)
      return one
    }
    const a = add('a')
    jest.advanceTimersByTime(300)
    const b = add('b')
    add('c')
    jest.advanceTimersByTime(300)
    const d = add('d')
    expect(jest.getTimerCount()).toBe(1)
    leave(b) // from the middle
    leave(b) // twice does nothing
    jest.advanceTimersByTime(399)
    expect(late).toEqual([])
    jest.advanceTimersByTime(1)
    expect(late).toEqual(['a'])
    leave(a) // after its time
    jest.advanceTimersByTime(300)
    expect(late).toEqual(['a', 'c'])
    leave(d) // the last one
    jest.advanceTimersByTime(2000)
    expect(late).toEqual(['a', 'c'])
    expect(jest.getTimerCount()).toBe(0)
    add('e')
    jest.advanceTimersByTime(1000)
    expect(late).toEqual(['a', 'c', 'e'])
  })
})
