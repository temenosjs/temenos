import { afterEach, describe, expect, it } from 'bun:test'
import { Cron } from 'croner'
import { createApp, cron, Database, definePlugin, job, Queue } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { CRON, holdUntil, stopCrons } from '../src/jobs/cron'
import type { QueueProvider } from '../src/plugins/contracts'
import { registryOf } from '../src/plugins/registry'
import { testApp } from '../src/testing'

const quiet = { logger: { level: 'silent' as const } }
const skew = CRON.skewMs
CRON.skewMs = 0
afterEach(() => {
  CRON.skewMs = 0
})

/** A fake database whose advisory locks are shared by every app using the same `held` set. */
function lockingDb(held: Set<string>, withLock = true) {
  return definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        transaction: async (fn) => fn({}),
        ping: async () => {},
        ...(withLock && {
          async tryLock(key: string, work: () => Promise<void>) {
            if (held.has(key)) return false
            held.add(key)
            try {
              await work()
              return true
            } finally {
              held.delete(key)
            }
          },
        }),
      }),
  })()
}

const start = async (app: { handle: (r: Request) => Promise<Response> }) =>
  app.handle(new Request('http://localhost/none')).catch(() => undefined)

describe('cron()', () => {
  it('validates the name, the expression and the time zone when declared', () => {
    expect(cron('daily-schedule', '0 6 * * *', async () => {}).cronName).toBe('daily-schedule')
    expect(() => cron('Daily', '0 6 * * *', async () => {})).toThrow(TemenosConfigError)
    expect(() => cron('x', 'every day', async () => {})).toThrow(TemenosConfigError)
    expect(() => cron('x', '0 6 * * *', async () => {}, { timezone: 'Mars/Base' })).toThrow(
      TemenosConfigError,
    )
    expect(() => cron('x', '0 6 * * *', async () => {}, { timezone: 'Asia/Kolkata' })).not.toThrow()
  })

  it('refuses a cron and a job with one name, and two crons with one name', async () => {
    const a = createApp(quiet)
      .use(job('same', async () => {}))
      .use(cron('same', '* * * * *', async () => {}))
    expect((await a.handle(new Request('http://localhost/x'))).status).toBe(500)
    const b = createApp(quiet)
      .use(cron('twice', '* * * * *', async () => {}))
      .use(cron('twice', '* * * * *', async () => {}))
    expect((await b.handle(new Request('http://localhost/x'))).status).toBe(500)
  })
})

describe('cron with a queue provider', () => {
  it('hands the schedule to the queue, with the time zone, and runs the handler when the queue does', async () => {
    const calls: unknown[][] = []
    const handlers = new Map<string, () => unknown>()
    const impl: QueueProvider = {
      add: async () => {},
      process: async (name, handler) => void handlers.set(name, handler as () => unknown),
      schedule: async (...args) => void calls.push(args),
      cancel: async () => {},
    }
    const queue = definePlugin({
      name: 'fake-queue',
      provides: Queue,
      setup: ({ provide }) => provide(Queue, impl),
    })()
    let ran = 0
    const app = createApp(quiet)
      .use(queue)
      .use(
        cron(
          'daily-schedule',
          '0 6 * * *',
          async () => {
            ran++
          },
          { timezone: 'Asia/Kolkata' },
        ),
      )
    await start(app)
    expect(calls).toEqual([['daily-schedule', '0 6 * * *', { timezone: 'Asia/Kolkata' }]])
    await handlers.get('daily-schedule')?.()
    expect(ran).toBe(1)
  })
})

describe('cron with a queue provider that cannot schedule', () => {
  it('keeps the timer and the database lock, and never asks the queue to process it', async () => {
    const processed: string[] = []
    // no `schedule`: a broker such as SQS or RabbitMQ has no cron
    const impl: QueueProvider = {
      add: async () => {},
      process: async (name) => void processed.push(name),
      cancel: async () => {},
    }
    const queue = definePlugin({
      name: 'fake-queue',
      provides: Queue,
      setup: ({ provide }) => provide(Queue, impl),
    })()
    const held = new Set<string>()
    let ran = 0
    const app = createApp(quiet)
      .use(lockingDb(held))
      .use(queue)
      .use(
        cron('every-second', '* * * * * *', async () => {
          ran++
        }),
      )
    await start(app)
    await Bun.sleep(1500)
    expect(ran).toBeGreaterThanOrEqual(1)
    expect(processed).not.toContain('every-second')
    await stopCrons(registryOf(app) as never)
  })
})

describe('cron without a queue (timer and lock)', () => {
  const tick = '* * * * * *'

  it('runs on schedule, and stops when the app stops', async () => {
    let ran = 0
    const app = createApp(quiet)
      .use(lockingDb(new Set()))
      .use(
        cron('ticker', tick, async () => {
          ran++
        }),
      )
    await start(app)
    await Bun.sleep(2300)
    expect(ran).toBeGreaterThanOrEqual(1)
    await stopCrons(registryOf(app) as never)
    const after = ran
    await Bun.sleep(1300)
    expect(ran).toBe(after)
  })

  it('two instances: each occurrence runs on exactly one of them', async () => {
    const held = new Set<string>()
    const ran: string[] = []
    const make = (id: string) =>
      createApp(quiet)
        .use(lockingDb(held))
        .use(
          cron('ticker', tick, async () => {
            ran.push(id)
            await Bun.sleep(200) // long enough that the other instance's timer fires meanwhile
          }),
        )
    const a = make('a')
    const b = make('b')
    await Promise.all([start(a), start(b)])
    await Bun.sleep(2300)
    await Promise.all([stopCrons(registryOf(a) as never), stopCrons(registryOf(b) as never)])
    // 2 or 3 occurrences passed; never one occurrence run by both
    expect(ran.length).toBeGreaterThanOrEqual(1)
    expect(ran.length).toBeLessThanOrEqual(3)
  })

  it('a run longer than the interval makes the next occurrence skip', async () => {
    let ran = 0
    const app = createApp(quiet)
      .use(lockingDb(new Set()))
      .use(
        cron('slow', tick, async () => {
          ran++
          await Bun.sleep(2500)
        }),
      )
    await start(app)
    await Bun.sleep(2300)
    await stopCrons(registryOf(app) as never)
    expect(ran).toBe(1)
  })

  it('a failing handler does not stop the schedule', async () => {
    let ran = 0
    const app = createApp(quiet)
      .use(lockingDb(new Set()))
      .use(
        cron('flaky', tick, async () => {
          ran++
          throw new Error('nope')
        }),
      )
    await start(app)
    await Bun.sleep(2300)
    await stopCrons(registryOf(app) as never)
    expect(ran).toBeGreaterThanOrEqual(2)
  })

  it('with no lock available it still runs (one instance assumed)', async () => {
    let ran = 0
    const app = createApp(quiet)
      .use(lockingDb(new Set(), false))
      .use(
        cron('nolock', tick, async () => {
          ran++
        }),
      )
    await start(app)
    await Bun.sleep(1500)
    await stopCrons(registryOf(app) as never)
    expect(ran).toBeGreaterThanOrEqual(1)
  })
})

describe('cron lock hold (clock skew window)', () => {
  const at = new Date('2026-01-01T00:00:00Z')
  const hold = (expression: string) =>
    holdUntil(at, new Cron(expression, { paused: true })) - at.getTime()

  it('holds the full skew window when the next occurrence is further away', () => {
    CRON.skewMs = 5_000
    expect(hold('* * * * *')).toBe(5_000)
    expect(hold('*/10 * * * * *')).toBe(5_000)
  })

  it('lets go before the next occurrence when it comes sooner than the skew window', () => {
    CRON.skewMs = 5_000
    expect(hold('* * * * * *')).toBe(750) // 1 s apart: a quarter of the gap is kept free
    expect(hold('*/2 * * * * *')).toBe(1_750) // 2 s apart: let go 250 ms before
    expect(hold('*/5 * * * * *')).toBe(4_750)
  })

  it('every second, with the real skew window, two instances run each occurrence once and on schedule', async () => {
    CRON.skewMs = skew
    const held = new Set<string>()
    const runs: { id: string; second: number }[] = []
    const make = (id: string) =>
      createApp(quiet)
        .use(lockingDb(held))
        .use(
          cron('every-second', '* * * * * *', async () => {
            runs.push({ id, second: Math.round(Date.now() / 1000) })
          }),
        )
    const a = make('a')
    const b = make('b')
    await Promise.all([start(a), start(b)])
    await Bun.sleep(4300)
    await Promise.all([stopCrons(registryOf(a) as never), stopCrons(registryOf(b) as never)])
    const seconds = runs.map((r) => r.second)
    // 4 or 5 occurrences passed; before the fix the 5 s hold let only one of them run
    expect(runs.length).toBeGreaterThanOrEqual(4)
    expect(new Set(seconds).size).toBe(seconds.length)
  }, 10_000)
})

describe('cron in tests', () => {
  it('t.queue lists the schedule and runs it on demand', async () => {
    let ran = 0
    const nightly = cron('nightly', '0 2 * * *', async () => {
      ran++
    })
    const app = createApp(quiet).use(nightly)
    const t = testApp(app)
    await start(app)
    expect(t.queue.cron).toEqual([{ job: 'nightly', cron: '0 2 * * *' }])
    await t.queue.run('nightly')
    expect(ran).toBe(1)
    await t.stop()
  })

  it('a second testApp() of the same app gets the cron in its own queue', async () => {
    let ran = 0
    const weekly = cron('weekly', '0 3 * * 1', async () => {
      ran++
    })
    const app = createApp(quiet).use(weekly)
    for (const _ of [1, 2]) {
      const t = testApp(app)
      await app.handle(new Request('http://localhost/none'))
      await t.queue.run('weekly')
      await t.stop()
    }
    expect(ran).toBe(2)
  })
})

void skew
