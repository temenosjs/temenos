import { describe, expect, it } from 'bun:test'
import { createApp, definePlugin, job, Queue, queue, tenantFromHeader, transaction } from '../src'
import { EVENTS, JOB_EVENT, relayOnce, settleEvents, stopEvents } from '../src/events/engine'
import type { QueueProvider } from '../src/plugins/contracts'
import { registryOf } from '../src/plugins/registry'
import { fakeDatabase, fakeOutbox, type OutboxRow } from './fixtures/fake-outbox'

/** A queue whose `add` can be made to fail, as Redis being down does. */
function flakyQueue() {
  const added: { job: string; payload: unknown; options: unknown }[] = []
  const state: { down: boolean; hang?: Promise<void> } = { down: false }
  const impl: QueueProvider = {
    async add(name, payload, options) {
      if (state.down) throw new Error('connect ECONNREFUSED 127.0.0.1:6379')
      await state.hang
      added.push({ job: name, payload, options })
    },
    async process() {},
    async cancel() {},
  }
  const plugin = definePlugin({
    name: 'flaky-queue',
    provides: Queue,
    setup: ({ provide }) => provide(Queue, impl),
  })()
  return { added, state, plugin }
}

const sendReminder = job('send-reminder', async (_p: { loanId: string }) => {})

function build(body: () => Promise<unknown>, withOutbox = true) {
  const outbox = fakeOutbox()
  const db = fakeDatabase(withOutbox ? outbox.store : undefined)
  const q = flakyQueue()
  const app = createApp({ logger: { level: 'silent' }, tenant: tenantFromHeader('x-tenant') })
    .use(db.plugin)
    .use(q.plugin)
    .use(sendReminder)
    .get('/run', async () => {
      try {
        await body()
        return 'ok'
      } catch (error) {
        return `threw: ${(error as Error).message}`
      }
    })
  return { app, rows: outbox.rows, db, q }
}

/** Not testApp(): it would put its own queue in place of the flaky one. */
function harness(app: object) {
  const registry = registryOf(app as never) as never
  return {
    events: { flush: () => settleEvents(registry) },
    stop: () => stopEvents(registry),
  }
}

const run = (app: { handle: (r: Request) => Promise<Response> }, tenant = 'acme') =>
  app
    .handle(new Request('http://localhost/run', { headers: { 'x-tenant': tenant } }))
    .then((r) => r.text())

const jobRows = (rows: Map<string, OutboxRow>) =>
  [...rows.values()].filter((r) => r.name === JOB_EVENT)

describe('queue.add inside transaction() with an outbox', () => {
  it('is written with the data and added to the queue after the commit', async () => {
    let addedBeforeCommit = -1
    const { app, rows, q } = build(() =>
      transaction(async () => {
        await queue.add(sendReminder, { loanId: 'l1' }, { key: 'reminder:l1' })
        addedBeforeCommit = q.added.length
        expect(jobRows(rows)).toHaveLength(0) // written at commit, with the data
      }),
    )
    const t = harness(app)
    expect(await run(app)).toBe('ok')
    // in the queue when transaction() returns, as when queue.add ran inline
    expect(addedBeforeCommit).toBe(0)
    expect(q.added).toEqual([
      {
        job: 'send-reminder',
        payload: { loanId: 'l1', $temenosTenant: 'acme' },
        options: expect.objectContaining({ key: 'reminder:l1' }),
      },
    ])
    await t.events.flush()
    expect(jobRows(rows)[0]?.state).toBe('delivered')
    await t.stop()
  })

  it('a rolled back transaction adds no job', async () => {
    const { app, rows, q } = build(() =>
      transaction(async () => {
        await queue.add(sendReminder, { loanId: 'l2' })
        throw new Error('no')
      }),
    )
    const t = harness(app)
    expect(await run(app)).toBe('threw: no')
    await t.events.flush()
    expect(q.added).toHaveLength(0)
    expect(rows.size).toBe(0)
    await t.stop()
  })

  it('a queue that is down after the commit loses nothing: the outbox retries', async () => {
    const { app, rows, q } = build(() =>
      transaction(async () => {
        await queue.add(sendReminder, { loanId: 'l3' })
      }),
    )
    const t = harness(app)
    q.state.down = true
    // the request succeeds: the job is safe in the outbox
    expect(await run(app)).toBe('ok')
    await t.events.flush()
    const row = jobRows(rows)[0] as OutboxRow
    expect(row.state).toBe('ready')
    expect(row.error).toContain('ECONNREFUSED')
    expect(q.added).toHaveLength(0)

    // Redis is back; the relay takes the row once it is due
    q.state.down = false
    row.retryAt = new Date(0)
    expect(await relayOnce(registryOf(app as never) as never)).toBe(1)
    await t.events.flush()
    expect(row.state).toBe('delivered')
    expect(q.added.map((a) => a.payload)).toEqual([{ loanId: 'l3', $temenosTenant: 'acme' }])
    await t.stop()
  })

  it('keeps the time a delay pointed at when the job was added', async () => {
    const before = Date.now()
    const { app, q } = build(() =>
      transaction(async () => {
        await queue.add(sendReminder, { loanId: 'l4' }, { delay: '1h' })
      }),
    )
    const t = harness(app)
    await run(app)
    await t.events.flush()
    const at = (q.added[0]?.options as { at?: Date } | undefined)?.at as Date
    expect(at).toBeInstanceOf(Date)
    expect(at.getTime()).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(at.getTime()).toBeLessThan(before + 3_600_000 + 5_000)
    await t.stop()
  })

  it('outside a transaction the job is added at once, and an error reaches the caller', async () => {
    const { app, q } = build(() => queue.add(sendReminder, { loanId: 'l5' }))
    const t = harness(app)
    expect(await run(app)).toBe('ok')
    expect(q.added).toHaveLength(1)
    q.state.down = true
    expect(await run(app)).toContain('ECONNREFUSED')
    await t.stop()
  })

  it('with no outbox table the job is added at once, inside the transaction', async () => {
    const { app, q } = build(
      () =>
        transaction(async () => {
          await queue.add(sendReminder, { loanId: 'l6' })
          expect(q.added).toHaveLength(1)
        }),
      false,
    )
    const t = harness(app)
    expect(await run(app)).toBe('ok')
    await t.stop()
  })
})

describe('a queue that does not answer (ADR-155)', () => {
  it('holds transaction() for a second at most, and the job still arrives once', async () => {
    const { app, rows, q } = build(() =>
      transaction(async () => {
        await queue.add(sendReminder, { loanId: 'l7' })
      }),
    )
    const t = harness(app)
    const answer = Promise.withResolvers<void>()
    q.state.hang = answer.promise
    const started = performance.now()
    expect(await run(app)).toBe('ok')
    const took = performance.now() - started
    expect(took).toBeGreaterThan(EVENTS.jobWaitMs - 100)
    expect(took).toBeLessThan(EVENTS.jobWaitMs + 1000)
    expect(jobRows(rows)[0]?.state).toBe('ready')
    answer.resolve()
    await t.events.flush()
    expect(jobRows(rows)[0]?.state).toBe('delivered')
    expect(q.added).toHaveLength(1)
    await t.stop()
  })
})
