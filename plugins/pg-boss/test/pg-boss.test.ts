import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { background, createApp, cron, job, Queue, queue, runWithContext } from 'temenos'
import { queueContract, startProvider } from 'temenos/testing/contracts'
import { pgBoss } from '../src'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const SCHEMA = 'pgboss_plugin_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('pg-boss tests skipped: run `docker compose up -d postgres`')

const quiet = { logger: { level: 'silent' as const } }
const running: { stop(force?: boolean): unknown }[] = []

/** An app with pg-boss, one job and a route that adds it; started for real so workers run. */
function start(handler: (payload: { n: number }) => unknown, retry?: Parameters<typeof job>[2]) {
  const work = job('count', handler, retry)
  const app = createApp(quiet)
    .use(pgBoss({ url: URL, schema: SCHEMA, pollSeconds: 0.5 }))
    .use(work)
    .post('/add', async ({ query }) => {
      const q = query as Record<string, string>
      await queue.add(
        work,
        { n: Number(q.n ?? 1) },
        {
          ...(q.key ? { key: q.key } : {}),
          ...(q.delay ? { delay: `${q.delay}s` as `${number}s` } : {}),
        },
      )
      return 'queued'
    })
    .post('/cancel', async ({ query }) => {
      await queue.cancel((query as Record<string, string>).key as string)
      return 'cancelled'
    })
    .listen(0)
  running.push(app)
  const post = async (path: string) =>
    (
      await fetch(`http://localhost:${app.server?.port}${path}`, {
        method: 'POST',
        headers: { 'x-user': 'u' },
      })
    ).text()
  return { app, post }
}

const until = async (check: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return true
    await Bun.sleep(100)
  }
  return false
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
  if (reachable) await client.unsafe(`drop schema if exists ${SCHEMA} cascade`)
})
afterAll(async () => {
  await client.close()
})

describe.skipIf(!reachable)('@temenosjs/pg-boss on Postgres', () => {
  it('runs a job added from a route, once', async () => {
    const seen: number[] = []
    const { post } = start((p) => void seen.push(p.n))
    expect(await post('/add?n=7')).toBe('queued')
    expect(await until(() => seen.length > 0)).toBe(true)
    await Bun.sleep(1200)
    expect(seen).toEqual([7])
  })

  it('retries a failing job with its policy, then succeeds', async () => {
    let tries = 0
    const { post } = start(
      () => {
        if (++tries < 2) throw new Error('not yet')
      },
      { retry: { attempts: 3, backoff: 'fixed', delay: '1s' } },
    )
    await post('/add')
    expect(await until(() => tries >= 2, 12000)).toBe(true)
    expect(tries).toBe(2)
  })

  it('delays a job and cancels it by key before it runs', async () => {
    const seen: number[] = []
    const { post } = start((p) => void seen.push(p.n))
    await post('/add?n=1&delay=30&key=reminder-1')
    await post('/add?n=2&delay=1&key=reminder-2')
    await post('/cancel?key=reminder-1')
    expect(await until(() => seen.includes(2), 10000)).toBe(true)
    const [{ n }] = await client.unsafe(
      `select count(*)::int as n from ${SCHEMA}.job where singleton_key = 'reminder-1' and state = 'cancelled'`,
    )
    expect(n).toBe(1)
    expect(seen).toEqual([2])
  })

  it('two instances share one queue: a job runs on exactly one of them', async () => {
    const seen: string[] = []
    const a = start((p) => void seen.push(`a${p.n}`))
    const b = start((p) => void seen.push(`b${p.n}`))
    for (let n = 1; n <= 6; n++) await a.post(`/add?n=${n}`)
    expect(await until(() => seen.length >= 6)).toBe(true)
    await Bun.sleep(1500)
    expect(seen.map((s) => s.slice(1)).sort()).toEqual(['1', '2', '3', '4', '5', '6'])
    void b
  })

  it('registers a cron as a queue schedule with its time zone', async () => {
    const app = createApp(quiet)
      .use(pgBoss({ url: URL, schema: SCHEMA, pollSeconds: 0.5 }))
      .use(cron('daily-schedule', '0 6 * * *', async () => {}, { timezone: 'Asia/Kolkata' }))
      .listen(0)
    running.push(app)
    const rows = await until(async () => {
      const found = await client.unsafe(`select * from ${SCHEMA}.schedule`).catch(() => [])
      return found.length > 0
    })
    expect(rows).toBe(true)
    const [row] = await client.unsafe(`select * from ${SCHEMA}.schedule`)
    expect(row).toMatchObject({
      name: 'daily-schedule',
      cron: '0 6 * * *',
      timezone: 'Asia/Kolkata',
    })
  })

  it('runs a cron by hand and shows how its last run went (ADR-160)', async () => {
    const app = createApp(quiet)
      .use(pgBoss({ url: URL, schema: SCHEMA, pollSeconds: 0.5 }))
      .use(cron('daily-report', '0 6 * * *', async () => {}))
      .listen(0)
    running.push(app)
    await runWithContext(app, async () => {
      const lastRun = async () =>
        (await background.jobs()).find((found) => found.name === 'daily-report')?.cron?.lastRun
      expect(await background.runCron('daily-report')).toBe(true)
      const end = Date.now() + 8000
      while (Date.now() < end && !(await lastRun())) await Bun.sleep(100)
      expect(await lastRun()).toMatchObject({ outcome: 'ok' })
    })
  }, 20_000)
})

if (reachable) {
  queueContract('@temenosjs/pg-boss', async () => {
    const { provider, stop } = await startProvider(
      pgBoss({ url: URL, schema: `${SCHEMA}_contract`, pollSeconds: 0.5 }),
      Queue,
    )
    return {
      provider,
      stop: async () => {
        await stop()
        await client.unsafe(`drop schema if exists ${SCHEMA}_contract cascade`)
      },
    }
  })
}

describe.skipIf(!reachable)('@temenosjs/pg-boss in /ready', () => {
  it('is listed as healthy while Postgres answers', async () => {
    const app = createApp(quiet).use(
      pgBoss({ url: URL, schema: `${SCHEMA}_ready`, pollSeconds: 0.5 }),
    )
    const res = await app.handle(new Request('http://localhost/ready'))
    expect(res.status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
    expect(((await res.json()) as any).checks).toEqual([{ plugin: 'pg-boss', ok: true }])
    await (app as unknown as { stop(): Promise<void> }).stop()
    await client.unsafe(`drop schema if exists ${SCHEMA}_ready cascade`)
  })
})

describe.skipIf(!reachable)('@temenosjs/pg-boss depth (ADR-132)', () => {
  it("reads the queue's counts (refreshed by pg-boss's monitor)", async () => {
    const { provider, stop } = await startProvider(
      pgBoss({ url: URL, schema: SCHEMA, pollSeconds: 0.5 }),
      Queue,
    )
    try {
      await provider.add('depth-check', { n: 1 }, { delay: 3600 })
      const depth = await provider.depth?.('depth-check')
      expect(depth).toEqual({
        waiting: expect.any(Number),
        delayed: expect.any(Number),
        active: expect.any(Number),
        failed: expect.any(Number),
      })
      expect(await provider.depth?.('never-made')).toEqual({ waiting: 0 })
    } finally {
      await stop()
    }
  })
})
