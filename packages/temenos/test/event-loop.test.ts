// ADR-191: a blocked event loop is noticed, and the request or job behind it named.
import { afterAll, beforeAll, beforeEach, expect, it, spyOn } from 'bun:test'
import { createApp, job, queue, routes } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Line = Record<string, any>
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
})
beforeEach(() => spy.mockClear())
afterAll(() => spy.mockRestore())
const blocks = (): Line[] =>
  spy.mock.calls
    .map((c: unknown[]) => JSON.parse(String(c[0])) as Line)
    .filter((l: Line) => 'blockedMs' in l)

const compute = (ms: number) => {
  const end = performance.now() + ms
  let n = 0
  while (performance.now() < end) n += Math.sqrt(n + 1)
  return n
}
const report = job('build-report', () => void compute(300))

const make = (blockedMs?: number | false) =>
  createApp({
    logger: { level: 'info', format: 'json', ...(blockedMs !== undefined && { blockedMs }) },
    security: { rateLimit: false },
    ops: { metrics: true },
  })
    .use(report)
    .use(
      routes('/books', { public: true })
        .get('/:id/report', () => {
          compute(300)
          return 'done'
        })
        .get('/wait', async () => {
          await Bun.sleep(700)
          return 'done'
        })
        .get('/still', () => {
          Bun.sleepSync(300)
          return 'done'
        })
        .post('/report', async () => {
          await queue.add(report, undefined as never)
          return {}
        }),
    )

async function listening(app: ReturnType<typeof make>, fn: (url: string) => Promise<void>) {
  app.listen(0)
  try {
    await Bun.sleep(100)
    await fn(`http://localhost:${app.server?.port}`)
    await Bun.sleep(150)
  } finally {
    await app.stop(true)
  }
}

it('names the route that blocked the loop first, and counts it', async () => {
  await listening(make(), async (url) => {
    const waiting = fetch(`${url}/books/wait`)
    await Bun.sleep(100)
    await fetch(`${url}/books/12/report`)
    await waiting
    const text = await (await fetch(`${url}/metrics`)).text()
    expect(text).toMatch(/temenos_event_loop_blocked_total [1-9]/)
    expect(text).toContain('temenos_event_loop_delay_seconds_bucket{le="0.01"}')
  })
  const line = blocks().find((l) => l.running[0] === 'GET /books/:id/report')
  expect(line).toMatchObject({
    level: 'warn',
    msg: expect.stringContaining('event loop was blocked'),
  })
  expect(line?.blockedMs).toBeGreaterThanOrEqual(200)
  expect(line?.running).toContain('GET /books/wait')
})

it('names a job', async () => {
  await listening(make(), async (url) => {
    await fetch(`${url}/books/report`, { method: 'POST' })
    await Bun.sleep(400)
  })
  expect(blocks().some((l) => l.running.includes('job build-report'))).toBe(true)
})

it('tells a process that got no CPU from one that computed', async () => {
  await listening(make(), async (url) => {
    await fetch(`${url}/books/still`)
  })
  expect(blocks().some((l) => /stood still/.test(l.msg))).toBe(true)
})

it('is silent when turned off, and keeps nothing after the app stopped', async () => {
  await listening(make(false), async (url) => {
    await fetch(`${url}/books/1/report`)
    expect(await (await fetch(`${url}/metrics`)).text()).toContain(
      'temenos_event_loop_delay_seconds',
    )
  })
  expect(blocks()).toHaveLength(0)
})
