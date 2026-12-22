import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { RedisClient } from 'bun'
import { background, createApp, cron, job, Queue, queue, runWithContext } from 'temenos'
import { queueContract, startProvider } from 'temenos/testing/contracts'
import { bullmq } from '../src'

const URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379'
const admin = new RedisClient(URL, { enableOfflineQueue: false })
const reachable = await admin.connect().then(
  () => true,
  () => false,
)
if (!reachable) console.warn('bullmq tests skipped: run `docker compose up -d redis`')

const PREFIX = `tbull${Math.random().toString(36).slice(2, 8)}`
const quiet = { logger: { level: 'silent' as const } }
const running: { stop(force?: boolean): unknown }[] = []

const until = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await Bun.sleep(100)
  }
  return check()
}

/** An app with BullMQ, one job and a route that adds it, started for real so workers run. */
function start(handler: (payload: { n: number }) => unknown, process = true) {
  const work = job('count', handler)
  const app = createApp(quiet)
    .use(bullmq({ url: URL, prefix: PREFIX, process }))
    .use(work)
    .post('/add', async ({ query }) => {
      const q = query as Record<string, string>
      await queue.add(work, { n: Number(q.n ?? 1) }, q.key ? { key: q.key } : {})
      return 'queued'
    })
    .listen(0)
  running.push(app)
  const post = (path: string) =>
    fetch(`http://localhost:${app.server?.port}${path}`, {
      method: 'POST',
      headers: { 'x-user': 'u' },
    }).then((r) => r.text())
  return { app, post }
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
  if (reachable) {
    const keys = (await admin.send('KEYS', [`${PREFIX}:*`])) as string[]
    if (keys.length) await admin.del(...keys)
  }
})
afterAll(() => admin.close())

describe.skipIf(!reachable)('@temenosjs/bullmq on Redis', () => {
  it('runs a job added from a route', async () => {
    const seen: number[] = []
    const { post } = start((p) => void seen.push(p.n))
    // the first request starts the plugins and their workers
    await post('/add?n=7')
    expect(await until(() => seen.length > 0)).toBe(true)
    expect(seen).toEqual([7])
  })

  it('runs a job once across two instances', async () => {
    const seen: number[] = []
    const a = start((p) => void seen.push(p.n))
    const b = start((p) => void seen.push(p.n))
    await a.post('/add?n=1') // starts a
    await b.post('/add?n=2') // starts b (and queues a second job)
    await a.post('/add?n=3')
    expect(await until(() => seen.length >= 3)).toBe(true)
    await Bun.sleep(500)
    expect(seen.sort()).toEqual([1, 2, 3])
  })

  it('adds jobs without running them with process: false, for a worker app to run', async () => {
    const onApi: number[] = []
    const onWorker: number[] = []
    const api = start((p) => void onApi.push(p.n), false)
    await api.post('/add?n=1')
    await api.post('/add?n=2')
    await Bun.sleep(500)
    expect(onApi).toEqual([])
    const worker = start((p) => void onWorker.push(p.n))
    await worker.post('/add?n=3') // starts the worker app
    expect(await until(() => onWorker.length >= 3)).toBe(true)
    expect(onWorker.sort()).toEqual([1, 2, 3])
    expect(onApi).toEqual([])
  })

  it('ignores a second add while a job with the same key exists', async () => {
    const seen: number[] = []
    const { post } = start((p) => void seen.push(p.n))
    await post('/add?n=1&key=once') // also starts the workers; the job may already run
    await post('/add?n=2&key=once')
    await until(() => seen.length >= 1)
    await Bun.sleep(500)
    expect(seen.length).toBeLessThanOrEqual(2)
    expect(seen[0]).toBe(1)
  })

  it('refuses a job name BullMQ cannot use', async () => {
    const { provider, stop } = await startProvider(bullmq({ url: URL, prefix: PREFIX }), Queue)
    try {
      await expect(provider.add('a:b', null)).rejects.toThrow("contains ':'")
    } finally {
      await stop()
    }
  })

  it('needs a connection string', async () => {
    const saved = process.env.REDIS_URL
    delete process.env.REDIS_URL
    try {
      const app = createApp(quiet).use(bullmq())
      expect((await app.handle(new Request('http://localhost/x'))).status).toBe(500)
    } finally {
      if (saved !== undefined) process.env.REDIS_URL = saved
    }
  })

  it('keeps a cron run to look at, tries a failed one again, and runs the next one early (ADR-160)', async () => {
    let runs = 0
    let broken = true
    const app = createApp(quiet)
      .use(bullmq({ url: URL, prefix: PREFIX }))
      .use(
        cron('daily-fines', '0 6 * * *', async () => {
          runs++
          if (broken) throw new Error('fines table is locked')
        }),
      )
      .listen(0)
    running.push(app)
    await runWithContext(app, async () => {
      const delayed = () => background.list({ state: 'delayed', job: 'daily-fines' })
      const arrive = async (check: () => Promise<boolean>) => {
        const end = Date.now() + 8000
        while (Date.now() < end && !(await check())) await Bun.sleep(50)
        expect(await check()).toBe(true)
      }
      await arrive(async () => (await delayed()).length === 1)
      const [next] = await delayed()
      // the schedule holds it: it can be run early, not cancelled
      expect(await background.remove('daily-fines', next?.id as string)).toBe(false)
      expect(await background.retry('daily-fines', next?.id as string)).toBe(true)
      // the failed run waits for its next try beside the next occurrence
      await arrive(async () => runs === 1 && (await delayed()).length === 2)
      const again = (await delayed()).find((run) => run.error)
      expect(again).toMatchObject({ error: 'fines table is locked', attempts: 1 })
      expect(again?.maxAttempts).toBeGreaterThan(1)

      broken = false
      expect(await background.retry('daily-fines', again?.id as string)).toBe(true)
      await arrive(async () => runs === 2)
      const summary = async () =>
        (await background.jobs()).find((found) => found.name === 'daily-fines')
      await arrive(async () => (await summary())?.cron?.lastRun?.outcome === 'ok')
      expect(await delayed()).toHaveLength(1)

      // a run started by hand is kept as well, or the dashboard would not know its outcome
      expect(await background.runCron('daily-fines')).toBe(true)
      const done = () => background.list({ state: 'done', job: 'daily-fines' })
      await arrive(async () => runs === 3 && (await done()).length === 2)
    })
  }, 30_000)
})

describe.skipIf(!reachable)('@temenosjs/bullmq history (ADR-164)', () => {
  it('puts the jobs of an earlier minute where they ended', async () => {
    const redis = new RedisClient(URL)
    const work = job('renew-loan', async () => {})
    const app = createApp(quiet)
      .use(bullmq({ url: URL, prefix: PREFIX }))
      .use(work)
      .listen(0)
    running.push(app)
    await runWithContext(app, async () => {
      const seen = async () =>
        ((await background.history({ job: 'renew-loan' })) ?? []).flatMap((point, i, all) =>
          point.done > 0 ? [[all.length - 1 - i, point.done]] : [],
        )
      const run = async (total: number) => {
        await queue.add(work, undefined)
        const end = Date.now() + 8000
        const sum = async () => (await seen()).reduce((n, [, done]) => n + (done ?? 0), 0)
        while (Date.now() < end && (await sum()) < total) await Bun.sleep(50)
      }
      await run(1)
      await run(2)
      // as if both had ended three hours ago: the next one closes that minute
      const meta = `${PREFIX}:renew-loan:metrics:completed`
      await redis.send('HSET', [meta, 'prevTS', String(Date.now() - 3 * 3_600_000)])
      expect(await seen()).toEqual([[6, 2]])
      await run(3)
      expect(await seen()).toEqual([
        [6, 2],
        [0, 1],
      ])
    })
    redis.close()
  }, 30_000)
})

if (reachable) {
  queueContract('@temenosjs/bullmq', async () => {
    const { provider, stop } = await startProvider(bullmq({ url: URL, prefix: PREFIX }), Queue)
    return { provider, stop }
  })
}

describe.skipIf(!reachable)('@temenosjs/bullmq in /ready', () => {
  it('is listed as healthy while Redis answers', async () => {
    const app = createApp(quiet).use(bullmq({ url: URL, prefix: PREFIX }))
    const res = await app.handle(new Request('http://localhost/ready'))
    expect(res.status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
    expect(((await res.json()) as any).checks).toEqual([{ plugin: 'bullmq', ok: true }])
    await (app as unknown as { stop(): Promise<void> }).stop()
  })
})

describe.skipIf(!reachable)('@temenosjs/bullmq depth on /metrics (ADR-132)', () => {
  it('shows the jobs waiting and delayed in Redis', async () => {
    const work = job('count', () => {})
    const app = createApp({ ...quiet, ops: { metrics: true } })
      .use(bullmq({ url: URL, prefix: PREFIX, process: false }))
      .use(work)
      .post('/add', async () => {
        await queue.add(work, { n: 1 })
        await queue.add(work, { n: 2 })
        await queue.add(work, { n: 3 }, { delay: '1h' })
        return 'queued'
      })
      .listen(0)
    running.push(app)
    const base = `http://localhost:${app.server?.port}`
    await fetch(`${base}/add`, { method: 'POST' })
    const text = await (await fetch(`${base}/metrics`)).text()
    expect(text).toContain('temenos_jobs_waiting{queue="count"} 2')
    expect(text).toContain('temenos_jobs_delayed{queue="count"} 1')
    expect(text).toContain('temenos_jobs_active{queue="count"} 0')
    expect(text).toContain('temenos_jobs_failed{queue="count"} 0')
  })
})

describe.skipIf(!reachable)(
  '@temenosjs/bullmq and a job its workers keep dying on (ADR-142)',
  () => {
    it('runs onFailure when BullMQ fails a stalled job without running it', async () => {
      const ran: number[] = []
      const failed: { n: number; message: string }[] = []
      const work = job('stuck', (p: { n: number }) => void ran.push(p.n), {
        retry: { attempts: 3 },
        onFailure: (p, error) => void failed.push({ n: p.n, message: error.message }),
      })
      const make = (process: boolean) => {
        const app = createApp(quiet)
          .use(bullmq({ url: URL, prefix: PREFIX, process }))
          .use(work)
          .post('/add', async () => {
            await queue.add(work, { n: 9 }, { key: 'stuck-1' })
            return 'queued'
          })
          .listen(0)
        running.push(app)
        return (path: string) =>
          fetch(`http://localhost:${app.server?.port}${path}`, { method: 'POST' })
      }
      await make(false)('/add')
      // What BullMQ's stall check leaves when a worker died while running the job more than
      // maxStalledCount times (checked against bullmq 6.7 with two killed workers): the job is back in
      // `wait` with a deferred failure, and the next worker fails it without running it.
      await admin.send('HSET', [
        `${PREFIX}:stuck:k-stuck-1`,
        'defa',
        'job stalled more than allowable limit',
      ])
      await make(true)('/nothing') // starts the worker app
      expect(await until(() => failed.length > 0)).toBe(true)
      expect(failed).toEqual([{ n: 9, message: 'job stalled more than allowable limit' }])
      expect(ran).toEqual([])
      await Bun.sleep(300)
      expect(failed).toHaveLength(1)
    })
  },
)
