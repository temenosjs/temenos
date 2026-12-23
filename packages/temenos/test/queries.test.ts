// ADR-191: slow queries, one request running the same query many times (N+1), and their metrics.
import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { createApp, job, type LoggerOptions, queryStarted, queue, routes } from '../src'
import { withoutValues } from '../src/database/queries'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Line = Record<string, any>
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
})
beforeEach(() => spy.mockClear())
afterAll(() => spy.mockRestore())
const lines = (msg: RegExp): Line[] =>
  spy.mock.calls
    .map((c: unknown[]) => JSON.parse(String(c[0])) as Line)
    .filter((l: Line) => msg.test(l.msg))

const run = async (statement: string, ms = 0) => {
  const ended = queryStarted(statement)
  if (ms) await Bun.sleep(ms)
  ended()
}

const jobs = job('recount', async () => {
  for (let i = 0; i < 20; i++) await run(`select ${i}`)
})

const make = (logger: LoggerOptions = {}) =>
  createApp({
    logger: { level: 'info', format: 'json', ...logger },
    security: { rateLimit: false },
    ops: { metrics: true },
  })
    .use(jobs)
    .use(
      routes('/loans', { public: true })
        .get('/:id/members', async () => {
          await run('select * from loans')
          for (let i = 0; i < 12; i++) await run(`select * from members where id = ${i}`)
          return []
        })
        .get('/slow', async () => {
          await run(`select * from loans where email = 'ann@example.com'`, 40)
          return []
        })
        .get('/few', async () => {
          await Promise.all([1, 2, 3].map((id) => run(`select * from members where id = $${id}`)))
          return []
        })
        .post('/recount', async () => {
          await queue.add(jobs, undefined as never)
          return {}
        }),
    )

const hit = async (app: ReturnType<typeof make>, path: string, method = 'GET') => {
  const res = await app.handle(new Request(`http://localhost${path}`, { method }))
  await Bun.sleep(10) // the lines are written after the response
  return res
}

describe('withoutValues()', () => {
  const cases: [string, string][] = [
    ['select * from "loans" where "id" = $1', 'select * from "loans" where "id" = ?'],
    ["select 'it''s', 'a\\'b' from t1 where n = 1.5", 'select ?, ? from t1 where n = ?'],
    ['select * from b where id in ($1, $2, $3)', 'select * from b where id in (?)'],
    ['insert into b values ($1, $2), ($3, $4)', 'insert into b values (?)'],
    ['select 1 -- for ann@example.com\n from b /* secret */', 'select ? from b'],
    ['select $tag$ secret $tag$, $$x$$', 'select ?, ?'],
    ['select "ann@example.com"', 'select ?'],
    ["select 'never closed secret", 'select ?'],
    ['loans.find({ year: { $gt: ? } })', 'loans.find({ year: { $gt: ? } })'],
  ]
  for (const [given, expected] of cases)
    it(given.replaceAll('\n', ' '), () => {
      expect(withoutValues(given)).toBe(expected)
    })

  it('cuts a huge statement without leaving half a value in it', () => {
    const text = withoutValues(`select '${'secret '.repeat(5000)}'`)
    expect(text).toBe('select ?')
  })
})

describe('slow queries', () => {
  it('are logged with the request id, without values, and the slow request says what they took', async () => {
    const app = make({ queries: { slowMs: 20 }, requests: { slowMs: 20 } })
    const res = await hit(app, '/loans/slow')
    const [slow] = lines(/^slow query$/)
    expect(slow).toMatchObject({ level: 'warn', query: 'select * from loans where email = ?' })
    expect(slow?.durationMs).toBeGreaterThan(20)
    expect(slow?.requestId).toBe(res.headers.get('x-request-id'))
    expect(lines(/^request$/)[0]).toMatchObject({ slow: true, queries: 1 })
    expect(lines(/^request$/)[0]?.queriesMs).toBeGreaterThan(20)
    const text = await (await hit(app, '/metrics')).text()
    expect(text).toContain('temenos_db_slow_queries_total 1')
    expect(text).toContain('temenos_db_query_duration_seconds_count 1')
  })

  it('are not logged when faster than the limit, or when turned off', async () => {
    await hit(make(), '/loans/slow')
    await hit(make({ queries: { slowMs: false } }), '/loans/slow')
    await hit(make({ queries: false }), '/loans/slow')
    expect(lines(/slow query/)).toHaveLength(0)
  })
})

describe('the same query many times in one request', () => {
  it('is logged once a minute for the route, and counted every time', async () => {
    const app = make()
    await hit(app, '/loans/1/members')
    await hit(app, '/loans/2/members')
    expect(lines(/N\+1/)).toEqual([
      expect.objectContaining({
        level: 'warn',
        route: '/loans/:id/members',
        times: 12,
        query: 'select * from members where id = ?',
        requestId: expect.any(String),
      }),
    ])
    expect(await (await hit(app, '/metrics')).text()).toContain(
      'temenos_db_repeated_queries_total 2',
    )
  })

  it('is silent below the limit, when turned off, and for a job, whose loops are its work', async () => {
    const app = make()
    await hit(app, '/loans/few')
    await hit(app, '/loans/recount', 'POST')
    await Bun.sleep(30)
    await hit(make({ queries: { repeated: false } }), '/loans/1/members')
    await hit(make({ queries: { repeated: 13 } }), '/loans/1/members')
    expect(lines(/N\+1/)).toHaveLength(0)
  })

  it('is logged when request lines are off', async () => {
    await hit(make({ requests: false }), '/loans/1/members')
    expect(lines(/N\+1/)).toHaveLength(1)
  })
})

it('queryStarted() does nothing outside a request or job', async () => {
  await run('select 1')
  expect(spy).not.toHaveBeenCalled()
})

it('createApp checks the settings', () => {
  expect(() => make({ queries: { slowMs: 0 } })).toThrow('slowMs')
  expect(() => make({ queries: { repeated: 1 } })).toThrow('repeated')
  expect(() => make({ blockedMs: 5 })).toThrow('blockedMs')
})
