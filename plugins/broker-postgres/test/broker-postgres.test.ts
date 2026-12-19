import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { Broker, createApp, emit, event, on, t, transaction } from 'temenos'
import { brokerContract, startProvider } from 'temenos/testing/contracts'
import { brokerPostgres, postgresBroker } from '../src'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const probe = new SQL(URL)
const reachable = await probe`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('broker-postgres tests skipped: run `docker compose up -d postgres`')
const schema = `broker_${crypto.randomUUID().slice(0, 8)}`

afterAll(async () => {
  if (reachable) await probe.unsafe(`drop schema if exists "${schema}" cascade`)
  await probe.close()
})

if (reachable) {
  brokerContract('broker-postgres', async () => {
    const { provider, stop } = await startProvider(
      brokerPostgres({ url: URL, schema, pollMs: 100 }),
      Broker,
    )
    return { provider, stop }
  })
}

describe.skipIf(!reachable)('@temenosjs/broker-postgres', () => {
  it('rejects a schema name that is not a plain identifier', () => {
    expect(() =>
      postgresBroker(probe, { schema: 'x"; drop', pollMs: 100, leaseSeconds: 1, retentionDays: 7 }),
    ).toThrow(/schema/)
  })

  it('logs, as JSON lines, when its connection drops and when it is back', async () => {
    const lines: { level: string; message: string; fields?: Record<string, unknown> }[] = []
    const logger = {
      warn: (message: string, fields?: Record<string, unknown>) =>
        lines.push({ level: 'warn', message, ...(fields ? { fields } : {}) }),
      info: (message: string, fields?: Record<string, unknown>) =>
        lines.push({ level: 'info', message, ...(fields ? { fields } : {}) }),
      debug: () => undefined,
    }
    const sql = new SQL(URL)
    const own = `${schema}_drop`
    const broker = postgresBroker(sql, {
      schema: own,
      pollMs: 50,
      leaseSeconds: 1,
      retentionDays: 7,
      logger,
    })
    await broker.start()
    try {
      // Bun's own retry line for this channel goes to the logger, not to the console
      console.warn('bun:sql LISTEN "' + own + '_wake" failed, retrying: Connection refused')
      expect(lines.at(-1)).toMatchObject({
        level: 'warn',
        message: 'broker lost its connection to Postgres; reconnecting',
        fields: { reason: 'Connection refused' },
      })
      // Postgres drops the listening connection, as on a restart: the LISTEN comes back
      await probe.unsafe(
        `select pg_terminate_backend(pid) from pg_stat_activity
         where query = 'LISTEN "${own}_wake"' and pid <> pg_backend_pid()`,
      )
      const end = Date.now() + 10_000
      while (Date.now() < end && !lines.some((l) => l.message === 'broker reconnected to Postgres'))
        await Bun.sleep(50)
      const back = lines.find((l) => l.message === 'broker reconnected to Postgres')
      expect(back?.fields?.downMs).toBeNumber()
    } finally {
      await broker.stop()
      await sql.close()
      await probe.unsafe(`drop schema if exists "${own}" cascade`)
    }
  })

  it('redelivers a message whose instance stopped answering, after the lease', async () => {
    const sql = new SQL(URL)
    const broker = postgresBroker(sql, { schema, pollMs: 50, leaseSeconds: 1, retentionDays: 7 })
    await broker.start()
    const topic = `lease.${crypto.randomUUID().slice(0, 8)}.v1`
    const seen: number[] = []
    let hang = true
    const sub = await broker.subscribe(
      { topic, group: 'notifications', prefetch: 1 },
      async (d) => {
        seen.push(d.attempt)
        if (hang) {
          hang = false
          await new Promise(() => {}) // a crashed instance never answers
        }
        return { type: 'ack' }
      },
    )
    await broker.publish({
      id: crypto.randomUUID(),
      topic,
      type: 'lease',
      version: 1,
      occurredAt: new Date().toISOString(),
      source: 'loans',
      requestId: null,
      actor: null,
      headers: {},
      payload: {},
    })
    while (seen.length === 0) await Bun.sleep(20)
    // a second subscription of the group takes it once the first lease runs out
    const other: number[] = []
    const second = await broker.subscribe(
      { topic, group: 'notifications', prefetch: 1 },
      async (d) => {
        other.push(d.attempt)
        return { type: 'ack' }
      },
    )
    const end = Date.now() + 5000
    while (other.length === 0 && Date.now() < end) await Bun.sleep(50)
    expect(seen).toEqual([1])
    expect(other).toEqual([2]) // the lost delivery counts as an attempt
    await second.close()
    void sub
    await sql.close()
  })

  it('prunes messages past retention that no group still has to handle', async () => {
    const sql = new SQL(URL)
    const broker = postgresBroker(sql, { schema, pollMs: 50, leaseSeconds: 1, retentionDays: 7 })
    await broker.start()
    await sql.unsafe(
      `insert into "${schema}".messages (id, topic, body, published_at) values
       ('old-done', 'x.v1', '{}', now() - interval '8 days'),
       ('old-dead', 'x.v1', '{}', now() - interval '8 days'),
       ('new', 'x.v1', '{}', now())`,
    )
    await sql.unsafe(
      `insert into "${schema}".deliveries (message_id, topic, grp, dead_at, reason) values ('old-dead', 'x.v1', 'g', now(), 'bad')`,
    )
    expect(await broker.prune()).toBe(1)
    const left = await sql.unsafe(
      `select id from "${schema}".messages where topic = 'x.v1' order by id`,
    )
    expect(left.map((r: { id: string }) => r.id)).toEqual(['new', 'old-dead'])
    await broker.stop()
    await sql.close()
  })

  it('carries an event from one service to another, end to end', async () => {
    const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 1 })
    const seen: string[] = []
    const plugin = () => brokerPostgres({ url: URL, schema, pollMs: 100 })
    const notifications = createApp({
      service: { name: 'notifications' },
      logger: { level: 'silent' },
    })
      .use(plugin())
      .use(on(LoanOpened, async ({ loanId }) => void seen.push(loanId)))
      .get('/', () => 'ok')
    const loans = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
      .use(plugin())
      .post('/', () => {
        emit(LoanOpened, { loanId: 'l-pg' })
        return 'ok'
      })
    void transaction
    await notifications.handle(new Request('http://localhost/'))
    const { settleEvents } = await import('../../../packages/temenos/src/events/engine')
    const { registryOf } = await import('../../../packages/temenos/src/plugins/registry')
    await settleEvents(registryOf(notifications) as never)
    await loans.handle(new Request('http://localhost/', { method: 'POST' }))
    const end = Date.now() + 5000
    while (seen.length === 0 && Date.now() < end) await Bun.sleep(50)
    expect(seen).toEqual(['l-pg'])
    const { shutdown } = await import('../../../packages/temenos/src/elysia/shutdown')
    await shutdown(loans as never, registryOf(loans) as never)
    await shutdown(notifications as never, registryOf(notifications) as never)
  })
})
