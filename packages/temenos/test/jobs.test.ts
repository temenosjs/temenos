import { describe, expect, it } from 'bun:test'
import { createApp, currentTenant, definePlugin, job, Queue, queue, tenantFromHeader } from '../src'
import { requireContext } from '../src/context'
import { TemenosConfigError } from '../src/errors/config-error'
import type { QueueProvider } from '../src/plugins/contracts'
import { testApp } from '../src/testing'

const quiet = { logger: { level: 'silent' as const } }

/** A queue provider that records calls and lets the test run a job's handler. */
function recordingQueue() {
  const calls: { op: string; args: unknown[] }[] = []
  const handlers = new Map<string, (payload: unknown) => unknown>()
  const impl: QueueProvider = {
    async add(...args) {
      calls.push({ op: 'add', args })
    },
    async process(name, handler, options) {
      handlers.set(name, handler)
      calls.push({ op: 'process', args: [name, options] })
    },
    async schedule(...args) {
      calls.push({ op: 'schedule', args })
    },
    async cancel(key) {
      calls.push({ op: 'cancel', args: [key] })
    },
  }
  const plugin = definePlugin({
    name: 'fake-queue',
    provides: Queue,
    setup: ({ provide }) => provide(Queue, impl),
  })
  return { calls, handlers, plugin: plugin() }
}

const call = (app: { handle: (r: Request) => Promise<Response> }, path = '/run') =>
  app.handle(new Request(`http://localhost${path}`)).then((r) => r.text())

describe('job()', () => {
  it('accepts lower-case dotted and dashed names, rejects others', () => {
    expect(job('send-reminder', async () => {}).jobName).toBe('send-reminder')
    for (const bad of ['', 'SendReminder', 'send_reminder', '-x'])
      expect(() => job(bad, async () => {})).toThrow(TemenosConfigError)
  })

  it('rejects an invalid retry', () => {
    expect(() => job('x', async () => {}, { retry: { attempts: 0 } })).toThrow(RangeError)
    expect(() => job('x', async () => {}, { retry: { delay: 'soon' as never } })).toThrow(
      TemenosConfigError,
    )
  })
})

describe('queue with a provider', () => {
  const reminder = job('send-reminder', async (_p: { loanId: string }) => {}, {
    retry: { attempts: 5, backoff: 'fixed', delay: '2m' },
  })

  it('adds with at, delay, key and the retry policy, and cancels', async () => {
    const q = recordingQueue()
    const at = new Date(Date.now() + 60_000)
    const app = createApp(quiet)
      .use(q.plugin)
      .use(reminder)
      .get('/run', async () => {
        await queue.add(reminder, { loanId: 'l1' }, { at, key: 'reminder:l1' })
        await queue.add(reminder, { loanId: 'l2' }, { delay: '30s' })
        await queue.cancel('reminder:l1')
        return 'ok'
      })
    expect(await call(app)).toBe('ok')
    const retry = { attempts: 5, backoff: 'fixed', delay: 120 }
    expect(q.calls.map((c) => c.op)).toEqual(['process', 'add', 'add', 'cancel'])
    expect(q.calls[0]?.args).toEqual(['send-reminder', { retry }])
    expect(q.calls[1]?.args).toEqual([
      'send-reminder',
      { loanId: 'l1' },
      { retry, at, key: 'reminder:l1' },
    ])
    expect(q.calls[2]?.args).toEqual(['send-reminder', { loanId: 'l2' }, { retry, delay: 30 }])
    expect(q.calls[3]?.args).toEqual(['reminder:l1'])
  })

  it('runs the handler in a context with a request id, and rethrows its error for the provider', async () => {
    const q = recordingQueue()
    let seen = ''
    const failing = job('flaky', async (_p: { n: number }) => {
      seen = requireContext('test').requestId
      throw new Error('later')
    })
    const app = createApp(quiet)
      .use(q.plugin)
      .use(failing)
      .get('/run', () => 'ok')
    await call(app)
    const handler = q.handlers.get('flaky') as (p: unknown) => Promise<void>
    await expect(handler({ n: 1 })).rejects.toThrow('later')
    expect(seen).toBeTruthy()
  })

  it('requires the job to be registered and a request or job context', async () => {
    const stray = job('stray', async () => {})
    await expect(queue.add(stray, undefined)).rejects.toThrow(TemenosConfigError)
    const app = createApp(quiet).get('/run', async () => {
      try {
        await queue.add(stray, undefined)
        return 'ok'
      } catch (e) {
        return (e as Error).message
      }
    })
    expect(await call(app)).toContain('not registered')
  })

  it('refuses two jobs with one name', async () => {
    const app = createApp(quiet)
      .use(job('same', async () => {}))
      .use(job('same', async () => {}))
      .get('/run', () => 'ok')
    expect((await app.handle(new Request('http://localhost/run'))).status).toBe(500)
  })
})

describe('queue without a provider (memory)', () => {
  it('runs a job, and retries a failure with the job policy until it works', async () => {
    let tries = 0
    const done: string[] = []
    const flaky = job(
      'flaky-mail',
      async (p: { id: string }) => {
        if (++tries < 3) throw new Error('not yet')
        done.push(p.id)
      },
      { retry: { attempts: 3, backoff: 'fixed', delay: '10ms' } },
    )
    const app = createApp(quiet)
      .use(flaky)
      .get('/run', async () => {
        await queue.add(flaky, { id: 'a' })
        return 'ok'
      })
    await call(app)
    await Bun.sleep(150)
    expect(tries).toBe(3)
    expect(done).toEqual(['a'])
  })

  it('gives up after the attempts', async () => {
    let tries = 0
    const never = job(
      'never',
      async () => {
        tries++
        throw new Error('no')
      },
      { retry: { attempts: 2, backoff: 'fixed', delay: '5ms' } },
    )
    const app = createApp(quiet)
      .use(never)
      .get('/run', async () => {
        await queue.add(never, {})
        return 'ok'
      })
    await call(app)
    await Bun.sleep(100)
    expect(tries).toBe(2)
  })

  it('waits for a delay and can be cancelled by key', async () => {
    const ran: string[] = []
    const later = job('later', async (p: { id: string }) => void ran.push(p.id))
    const app = createApp(quiet)
      .use(later)
      .get('/run', async () => {
        await queue.add(later, { id: 'kept' }, { delay: '30ms', key: 'k1' })
        await queue.add(later, { id: 'dropped' }, { delay: '30ms', key: 'k2' })
        await queue.cancel('k2')
        expect(ran).toEqual([])
        return 'ok'
      })
    await call(app)
    await Bun.sleep(120)
    expect(ran).toEqual(['kept'])
  })

  it('the payload is JSON, as a stored job would be', async () => {
    let got: unknown
    const j = job('shape', async (p: { when: Date }) => {
      got = p
    })
    const app = createApp(quiet)
      .use(j)
      .get('/run', async () => {
        await queue.add(j, { when: new Date('2026-12-25T00:00:00Z') })
        return 'ok'
      })
    await call(app)
    await Bun.sleep(30)
    expect(got).toEqual({ when: '2026-12-25T00:00:00.000Z' })
  })
})

describe('jobs in tests', () => {
  it('t.queue records the job and runs it on demand', async () => {
    const seen: string[] = []
    const reminder = job('send-reminder', async (p: { loanId: string }) => void seen.push(p.loanId))
    const app = createApp(quiet)
      .use(reminder)
      .get('/run', async () => {
        await queue.add(reminder, { loanId: 'l9' }, { key: 'r:l9' })
        return 'ok'
      })
    const t = testApp(app)
    await call(app)
    expect(t.queue.scheduled(reminder)).toHaveLength(1)
    expect(t.queue.scheduled(reminder)[0]?.options?.key).toBe('r:l9')
    await t.queue.run(reminder)
    expect(seen).toEqual(['l9'])
    await t.stop()
  })

  describe('the tenant it was added in (ADR-130)', () => {
    const tenantApp = (
      seen: Array<{ payload: unknown; tenant: string | null }>,
      q?: ReturnType<typeof recordingQueue>,
    ) => {
      const fine = job(
        'fine-reminder',
        async (payload: unknown) => {
          seen.push({ payload, tenant: currentTenant() })
        },
        { retry: { attempts: 1, backoff: 'fixed', delay: '10ms' } },
      )
      const base = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') })
      return (q ? base.use(q.plugin) : base).use(fine).post('/run', async ({ body }) => {
        await queue.add(fine, body)
        return 'ok'
      })
    }
    const post = (
      app: { handle: (r: Request) => Promise<Response> },
      body: unknown,
      tenant?: string,
    ) =>
      app.handle(
        new Request('http://localhost/run', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(tenant ? { 'x-tenant': tenant } : {}),
          },
          body: JSON.stringify(body),
        }),
      )

    it('runs from memory in the tenant, with the payload as given', async () => {
      const seen: Array<{ payload: unknown; tenant: string | null }> = []
      const app = tenantApp(seen)
      await post(app, { fineId: 'f1' }, 'acme')
      await post(app, { fineId: 'f2' })
      await Bun.sleep(30)
      expect(seen).toContainEqual({ payload: { fineId: 'f1' }, tenant: 'acme' })
      expect(seen).toContainEqual({ payload: { fineId: 'f2' }, tenant: null })
    })

    it('a queue stores the tenant beside an object payload, and wraps any other payload', async () => {
      const q = recordingQueue()
      const seen: Array<{ payload: unknown; tenant: string | null }> = []
      const app = tenantApp(seen, q)
      await post(app, { fineId: 'f1' }, 'acme')
      await post(app, ['f2', 'f3'], 'globex')
      await post(app, { fineId: 'f4' })
      const added = q.calls.filter((c) => c.op === 'add').map((c) => c.args[1])
      expect(added).toEqual([
        { fineId: 'f1', $temenosTenant: 'acme' },
        { $temenosTenant: 'globex', $temenosPayload: ['f2', 'f3'] },
        { fineId: 'f4' },
      ])
      const handler = q.handlers.get('fine-reminder') as (p: unknown) => Promise<void>
      for (const stored of added) await handler(stored)
      expect(seen).toEqual([
        { payload: { fineId: 'f1' }, tenant: 'acme' },
        { payload: ['f2', 'f3'], tenant: 'globex' },
        { payload: { fineId: 'f4' }, tenant: null },
      ])
    })

    it('t.queue shows the payload and the tenant, and runs the job in it', async () => {
      const seen: Array<{ payload: unknown; tenant: string | null }> = []
      const app = tenantApp(seen)
      const t = testApp(app)
      await post(app, { fineId: 'f1' }, 'acme')
      expect(t.queue.scheduled('fine-reminder')).toEqual([
        {
          job: 'fine-reminder',
          payload: { fineId: 'f1' },
          options: expect.anything(),
          tenantId: 'acme',
        },
      ])
      await t.queue.run('fine-reminder')
      expect(seen).toEqual([{ payload: { fineId: 'f1' }, tenant: 'acme' }])
      await t.stop()
    })
  })
})
