// ADR-132: the database pool, transaction waits, database timeouts and job queues on /metrics, and a
// database timeout answering 503 DATABASE_TIMEOUT.
import { describe, expect, it } from 'bun:test'
import {
  createApp,
  Database,
  type DatabasePool,
  definePlugin,
  type JobDepth,
  job,
  Queue,
  queue,
  routes,
  transaction,
} from '../src'

const quiet = { logger: { level: 'silent' as const }, security: { rateLimit: false as const } }

class StatementTimeout extends Error {}

function fakeDatabase(options: { pool?: () => DatabasePool | undefined; delayMs?: number } = {}) {
  return definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        transaction: async (fn) => {
          if (options.delayMs) await Bun.sleep(options.delayMs)
          return fn({})
        },
        ping: async () => {},
        timeout: (error) => (error instanceof StatementTimeout ? 'statement' : undefined),
        ...(options.pool && { pool: options.pool }),
      }),
  })()
}

const scrape = async (app: { handle(request: Request): Promise<Response> | Response }) =>
  (await app.handle(new Request('http://localhost/metrics'))).text()

const line = (text: string, prefix: string) =>
  text.split('\n').find((l) => l.startsWith(`${prefix} `))

describe('database figures on /metrics', () => {
  it("shows the pool's figures when the provider reads them", async () => {
    const app = createApp({ ...quiet, ops: { metrics: true } }).use(
      fakeDatabase({ pool: () => ({ max: 10, open: 7, idle: 2, waiting: 4 }) }),
    )
    const text = await scrape(app)
    expect(line(text, 'temenos_db_pool_max')).toBe('temenos_db_pool_max 10')
    expect(text).toContain('temenos_db_pool_connections{state="busy"} 5')
    expect(text).toContain('temenos_db_pool_connections{state="idle"} 2')
    expect(line(text, 'temenos_db_pool_waiting')).toBe('temenos_db_pool_waiting 4')
  })

  it('leaves out what the driver does not tell, and survives a pool reader that throws', async () => {
    const onlyMax = await scrape(
      createApp({ ...quiet, ops: { metrics: true } }).use(
        fakeDatabase({ pool: () => ({ max: 5 }) }),
      ),
    )
    expect(onlyMax).toContain('temenos_db_pool_max 5')
    expect(onlyMax).not.toContain('temenos_db_pool_connections')
    expect(onlyMax).not.toContain('temenos_db_pool_waiting')

    const broken = await scrape(
      createApp({ ...quiet, ops: { metrics: true } }).use(
        fakeDatabase({
          pool: () => {
            throw new Error('driver changed')
          },
        }),
      ),
    )
    expect(broken).not.toContain('temenos_db_pool_')
    expect(broken).toContain('temenos_db_transactions_open 0')
  })

  it('counts open transactions and how long each waited for its connection', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const app = createApp({ ...quiet, ops: { metrics: true } })
      .use(fakeDatabase({ delayMs: 30 }))
      .use(
        routes('/loans', { public: true }).post('/', () =>
          transaction(async () => {
            // a savepoint inside is neither counted again nor timed
            await transaction(async () => {})
            await held
            return 'ok'
          }),
        ),
      )
    const pending = app.handle(new Request('http://localhost/loans', { method: 'POST' }))
    await Bun.sleep(60)
    expect(await scrape(app)).toContain('temenos_db_transactions_open 1')
    release()
    expect((await pending).status).toBe(201)
    const text = await scrape(app)
    expect(text).toContain('temenos_db_transactions_open 0')
    expect(line(text, 'temenos_db_transaction_wait_seconds_count')).toBe(
      'temenos_db_transaction_wait_seconds_count 1',
    )
    // waited about 30 ms: not in the 25 ms bucket, in the 50 ms one
    expect(text).toContain('temenos_db_transaction_wait_seconds_bucket{le="0.025"} 0')
    expect(text).toContain('temenos_db_transaction_wait_seconds_bucket{le="0.05"} 1')
  })

  it('a database timeout answers 503 DATABASE_TIMEOUT with Retry-After and is counted', async () => {
    const app = createApp({ ...quiet, ops: { metrics: true } })
      .use(fakeDatabase())
      .use(
        routes('/loans', { public: true }).get('/', () => {
          throw new StatementTimeout('canceling statement due to statement timeout')
        }),
      )
    const res = await app.handle(new Request('http://localhost/loans'))
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('1')
    expect(await res.json()).toMatchObject({
      code: 'DATABASE_TIMEOUT',
      message: 'The database took too long to answer',
    })
    const text = await scrape(app)
    expect(text).toContain('temenos_db_timeouts_total{kind="statement"} 1')
    expect(text).toContain('temenos_db_timeouts_total{kind="connection"} 0')
  })

  it('shows no database lines without a database', async () => {
    const text = await scrape(createApp({ ...quiet, ops: { metrics: true } }))
    expect(text).not.toContain('temenos_db_')
  })
})

describe('job figures on /metrics', () => {
  it('reads the depth of every job from the queue provider', async () => {
    const asked: string[] = []
    const fakeQueue = definePlugin({
      name: 'fake-queue',
      provides: Queue,
      setup: ({ provide }) =>
        provide(Queue, {
          add: async () => {},
          process: async () => {},
          cancel: async () => {},
          depth: async (name): Promise<JobDepth> => {
            asked.push(name)
            if (name === 'fine-reminder') throw new Error('queue down')
            return { waiting: 12, delayed: 3, active: 2, failed: 1 }
          },
        }),
    })()
    const app = createApp({ ...quiet, ops: { metrics: true } })
      .use(fakeQueue)
      .use(job('send-receipt', async () => {}))
      .use(job('fine-reminder', async () => {}))
    await app.handle(new Request('http://localhost/nothing'))
    const text = await scrape(app)
    expect(asked.sort()).toEqual(['fine-reminder', 'send-receipt'])
    expect(text).toContain('temenos_jobs_waiting{queue="send-receipt"} 12')
    expect(text).toContain('temenos_jobs_delayed{queue="send-receipt"} 3')
    expect(text).toContain('temenos_jobs_active{queue="send-receipt"} 2')
    expect(text).toContain('temenos_jobs_failed{queue="send-receipt"} 1')
    // a queue that cannot be read leaves its own lines out, not the scrape
    expect(text).not.toContain('queue="fine-reminder"')
    expect(text).not.toContain('temenos_jobs_lag_seconds')
  })

  it('without a queue plugin, shows what waits in memory and counts runs by outcome', async () => {
    const receipt = job(
      'send-receipt',
      async (p: { fail: boolean }) => {
        if (p.fail) throw new Error('mail down')
      },
      { retry: { attempts: 1 } },
    )
    const later = job('fine-reminder', async () => {})
    const app = createApp({ ...quiet, ops: { metrics: true } })
      .use(receipt)
      .use(later)
      .post('/run', async () => {
        await queue.add(receipt, { fail: false })
        await queue.add(receipt, { fail: true })
        await queue.add(later, {}, { delay: '1h' })
        return 'ok'
      })
    await app.handle(new Request('http://localhost/run', { method: 'POST' }))
    await Bun.sleep(50)
    const text = await scrape(app)
    expect(text).toContain('temenos_jobs_delayed{queue="fine-reminder"} 1')
    expect(text).toContain('temenos_jobs_waiting{queue="fine-reminder"} 0')
    expect(text).toContain('temenos_jobs_lag_seconds{queue="send-receipt"} 0')
    expect(text).toContain('temenos_jobs_handled_total{queue="send-receipt",outcome="ok"} 1')
    expect(text).toContain('temenos_jobs_handled_total{queue="send-receipt",outcome="failed"} 1')
    expect(text).toContain('temenos_job_duration_seconds_count{queue="send-receipt"} 2')
  })
})
