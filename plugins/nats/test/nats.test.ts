import { afterAll, describe, expect, it } from 'bun:test'
import { jetstreamManager } from '@nats-io/jetstream'
import { connect } from '@nats-io/transport-node'
import { Broker, createApp, emit, event, on, t } from 'temenos'
import { brokerContract, startProvider } from 'temenos/testing/contracts'
import { nats } from '../src'

const servers = process.env.NATS_URL ?? 'nats://localhost:14222'
const probe = await connect({ servers, timeout: 1000 }).catch(() => undefined)
if (!probe) console.warn('nats tests skipped: run `docker compose up -d nats`')
const suffix = crypto.randomUUID().slice(0, 8)
const stream = `T_${suffix}`
const deadLetterStream = `T_${suffix}_DLQ`

afterAll(async () => {
  if (!probe) return
  const jsm = await jetstreamManager(probe)
  await jsm.streams.delete(stream).catch(() => undefined)
  await jsm.streams.delete(deadLetterStream).catch(() => undefined)
  await probe.close()
})

if (probe) {
  brokerContract('nats', async () => {
    const { provider, stop } = await startProvider(
      nats({ servers, stream, deadLetterStream }),
      Broker,
    )
    return { provider, stop }
  })
}

describe.skipIf(!probe)('@temenosjs/nats', () => {
  it('creates the two streams with the retention and duplicate window', async () => {
    const jsm = await jetstreamManager(probe as never)
    const info = await jsm.streams.info(stream)
    expect(info.config.subjects).toEqual(['events.>', 'retry.>'])
    expect(info.config.max_age).toBe(7 * 86_400 * 1_000_000_000)
    expect(info.config.duplicate_window).toBe(120 * 1_000_000_000)
    expect((await jsm.streams.info(deadLetterStream)).config.subjects).toEqual(['dlq.>'])
  })

  it('carries an event from one service to another, end to end', async () => {
    const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 1 })
    const seen: string[] = []
    const plugin = () => nats({ servers, stream, deadLetterStream })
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
        emit(LoanOpened, { loanId: 'l-nats' })
        return 'ok'
      })
    const { settleEvents } = await import('../../../packages/temenos/src/events/engine')
    const { registryOf } = await import('../../../packages/temenos/src/plugins/registry')
    const { shutdown } = await import('../../../packages/temenos/src/elysia/shutdown')
    await notifications.handle(new Request('http://localhost/'))
    await settleEvents(registryOf(notifications) as never)
    await loans.handle(new Request('http://localhost/', { method: 'POST' }))
    const end = Date.now() + 5000
    while (seen.length === 0 && Date.now() < end) await Bun.sleep(50)
    expect(seen).toEqual(['l-nats'])
    await shutdown(loans as never, registryOf(loans) as never)
    await shutdown(notifications as never, registryOf(notifications) as never)
  })
})
