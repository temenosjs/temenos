import { afterEach, describe, expect, it, jest } from 'bun:test'
import { createApp, routes } from '../src'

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
  it('each request gets its own, though one timer watches them all', async () => {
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
