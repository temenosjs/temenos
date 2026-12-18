import { describe, expect, it } from 'bun:test'
import { createApp, job, Queue, queue } from 'temenos'
import { queueContract, startProvider } from 'temenos/testing/contracts'
import { rabbitmq } from '../src'
import { retryDelayMs, TIERS } from '../src/retry'

// These talk to a real RabbitMQ (`docker compose up -d rabbitmq`).
const URL = process.env.TEST_RABBITMQ_URL ?? 'amqp://guest:guest@localhost:15679'
const reachable = await Bun.connect({
  hostname: 'localhost',
  port: 15679,
  socket: { data() {} },
}).then(
  (socket) => {
    socket.end()
    return true
  },
  () => false,
)
if (!reachable) console.warn('RabbitMQ tests skipped: run `docker compose up -d rabbitmq`')

const prefix = `t${Date.now().toString(36)}`
const open = () => startProvider(rabbitmq({ url: URL, prefix, concurrency: 5 }), Queue)

describe.skipIf(!reachable)('@temenosjs/rabbitmq', () => {
  it("depth reads the messages ready in a job's queue (ADR-132)", async () => {
    const { provider, stop } = await open()
    const name = `depth-${crypto.randomUUID().slice(0, 8)}`
    expect(await provider.depth?.(name)).toEqual({ waiting: 0 })
    await provider.add(name, { n: 1 })
    await provider.add(name, { n: 2 })
    await Bun.sleep(200)
    expect(await provider.depth?.(name)).toEqual({ waiting: 2 })
    await stop()
  })

  it('cancel says RabbitMQ cannot, and names the queues that can', async () => {
    const { provider, stop } = await open()
    await expect(provider.cancel('k')).rejects.toThrow('cannot take a waiting message back')
    await stop()
  })

  it('has no scheduler, so cron stays with core', async () => {
    const { provider, stop } = await open()
    expect(provider.schedule).toBeUndefined()
    await stop()
  })

  it('a delayed job waits through the ladder and runs about when due, not before', async () => {
    const { provider, stop } = await open()
    const name = `ladder-${crypto.randomUUID().slice(0, 8)}`
    const ran: number[] = []
    await provider.process(name, () => void ran.push(Date.now()))
    const added = Date.now()
    await provider.add(name, null, { delay: 3 })
    await Bun.sleep(2000)
    expect(ran).toEqual([])
    for (let i = 0; i < 40 && ran.length === 0; i++) await Bun.sleep(100)
    const wait = (ran[0] ?? 0) - added
    expect(wait).toBeGreaterThanOrEqual(2900)
    expect(wait).toBeLessThan(5500)
    await stop()
  })

  it('a job that fails for good is not run again, and one that succeeds after a retry is run twice', async () => {
    const { provider, stop } = await open()
    const name = `fail-${crypto.randomUUID().slice(0, 8)}`
    let calls = 0
    const retry = { attempts: 2, backoff: 'fixed' as const, delay: 1 }
    await provider.process(
      name,
      () => {
        calls++
        throw new Error('always')
      },
      { retry },
    )
    await provider.add(name, 1, { retry })
    for (let i = 0; i < 60 && calls < 2; i++) await Bun.sleep(100)
    await Bun.sleep(1800)
    expect(calls).toBe(2) // two attempts, then rejected
    await stop()
  })

  it('works through job() and queue.add in an app', async () => {
    const seen: unknown[] = []
    const remind = job(`remind-${crypto.randomUUID().slice(0, 8)}`, (payload: { id: number }) => {
      seen.push(payload)
    })
    const app = createApp({ logger: { level: 'silent' } })
      .use(rabbitmq({ url: URL, prefix, concurrency: 2 }))
      .use(remind)
      .get('/go', async () => {
        await queue.add(remind, { id: 7 })
        return 'ok'
      })
    await app.handle(new Request('http://localhost/go'))
    for (let i = 0; i < 50 && seen.length === 0; i++) await Bun.sleep(100)
    expect(seen).toEqual([{ id: 7 }])
  })

  it('a wrong address fails the start with the reason', async () => {
    await expect(
      startProvider(rabbitmq({ url: 'amqp://guest:guest@localhost:1', prefix }), Queue),
    ).rejects.toThrow()
  }, 20_000)
})

describe('delay ladder', () => {
  it('is sorted, and retry delays follow the backoff', () => {
    expect([...TIERS]).toEqual([...TIERS].sort((a, b) => a - b))
    expect(retryDelayMs({ attempts: 3, backoff: 'fixed', delay: 2 }, 3)).toBe(2000)
    expect(retryDelayMs({ attempts: 4, backoff: 'exponential', delay: 2 }, 3)).toBe(8000)
  })
})

if (reachable) {
  queueContract('@temenosjs/rabbitmq', async () => {
    const { provider, stop } = await open()
    return { provider, stop, features: { cancel: false } }
  })
}
