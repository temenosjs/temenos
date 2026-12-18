import { beforeAll, describe, expect, it } from 'bun:test'
import { GetQueueUrlCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs'
import { createApp, job, Queue, queue } from 'temenos'
import { queueContract, startProvider } from 'temenos/testing/contracts'
import { sqs } from '../src'
import { queueName, retryDelayMs } from '../src/retry'

// These talk to ElasticMQ, an SQS-compatible server (`docker compose up -d elasticmq`).
const ENDPOINT = process.env.TEST_SQS_ENDPOINT ?? 'http://localhost:9324'
const reachable = await fetch(ENDPOINT).then(
  () => true,
  () => false,
)
if (!reachable) console.warn('SQS tests skipped: run `docker compose up -d elasticmq`')
beforeAll(() => {
  process.env.AWS_ACCESS_KEY_ID = 'test'
  process.env.AWS_SECRET_ACCESS_KEY = 'test'
})

const prefix = `t${Date.now().toString(36)}-`
const open = (extra: Record<string, unknown> = {}) =>
  startProvider(
    sqs({ endpoint: ENDPOINT, prefix, concurrency: 5, waitSeconds: 1, ...extra }),
    Queue,
  )
const unique = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`

describe.skipIf(!reachable)('@temenosjs/sqs', () => {
  it("depth reads the queue's approximate counts (ADR-132)", async () => {
    const { provider, stop } = await open()
    const name = unique('depth')
    await provider.add(name, { n: 1 })
    await provider.add(name, { n: 2 })
    await provider.add(name, { n: 3 }, { delay: 300 })
    expect(await provider.depth?.(name)).toEqual({ waiting: 2, delayed: 1, active: 0 })
    await stop()
  })

  it('cancel says SQS cannot, and names the queues that can; there is no scheduler', async () => {
    const { provider, stop } = await open()
    await expect(provider.cancel('k')).rejects.toThrow('cannot find a waiting message by key')
    expect(provider.schedule).toBeUndefined()
    await stop()
  })

  it('a job added with a delay does not run before it, and runs after', async () => {
    const { provider, stop } = await open()
    const name = unique('delay')
    const ran: number[] = []
    await provider.process(name, () => void ran.push(Date.now()))
    const added = Date.now()
    await provider.add(name, null, { delay: 2 })
    await Bun.sleep(1200)
    expect(ran).toEqual([])
    for (let i = 0; i < 50 && ran.length === 0; i++) await Bun.sleep(100)
    expect((ran[0] ?? 0) - added).toBeGreaterThanOrEqual(1900)
    await stop()
  })

  it('a message that arrives before its due time is sent again, and runs only when due', async () => {
    const { provider, stop } = await open()
    const name = unique('long')
    const ran: number[] = []
    await provider.process(name, () => void ran.push(Date.now()))
    // what SQS delivers for a wait over 15 minutes: the delay was capped, so `due` is still ahead
    const client = new SQSClient({ region: 'us-east-1', endpoint: ENDPOINT })
    const { QueueUrl } = await client.send(
      new GetQueueUrlCommand({ QueueName: queueName(prefix, name) }),
    )
    const due = Date.now() + 3000
    await client.send(
      new SendMessageCommand({
        QueueUrl,
        MessageBody: JSON.stringify({ job: name, payload: 'x', due, attempt: 1 }),
      }),
    )
    await Bun.sleep(2000)
    expect(ran).toEqual([]) // received at least once by now, and put back
    for (let i = 0; i < 60 && ran.length === 0; i++) await Bun.sleep(100)
    expect(ran).toHaveLength(1)
    expect(ran[0]).toBeGreaterThanOrEqual(due - 50)
    client.destroy()
    await stop()
  })

  it('a job that fails is sent again after its backoff, and dropped once its attempts are used', async () => {
    const { provider, stop } = await open()
    const name = unique('fail')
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
    for (let i = 0; i < 80 && calls < 2; i++) await Bun.sleep(100)
    await Bun.sleep(2500)
    expect(calls).toBe(2)
    await stop()
  })

  it('works through job() and queue.add in an app', async () => {
    const seen: unknown[] = []
    const remind = job(unique('remind'), (payload: { id: number }) => {
      seen.push(payload)
    })
    const app = createApp({ logger: { level: 'silent' } })
      .use(sqs({ endpoint: ENDPOINT, prefix, waitSeconds: 1 }))
      .use(remind)
      .get('/go', async () => {
        await queue.add(remind, { id: 7 })
        return 'ok'
      })
    await app.handle(new Request('http://localhost/go'))
    for (let i = 0; i < 80 && seen.length === 0; i++) await Bun.sleep(100)
    expect(seen).toEqual([{ id: 7 }])
  })

  it('with create off, a queue that does not exist is a clear error', async () => {
    const { provider, stop } = await open({ create: false })
    const error = (await provider.add(unique('absent'), 1).catch((e: unknown) => e)) as Error
    expect(error.message).toContain('does not exist')
    await stop()
  })

  it('/ready reports the queue service', async () => {
    const app = createApp({ logger: { level: 'silent' } }).use(sqs({ endpoint: ENDPOINT, prefix }))
    expect((await app.handle(new Request('http://localhost/ready'))).status).toBe(200)
  })
})

describe('names and backoff', () => {
  it('queue names use only what SQS allows and stay within 80 characters', () => {
    expect(queueName('temenos-', 'send.reminder')).toBe('temenos-send_reminder')
    expect(() => queueName('p-', 'x'.repeat(90))).toThrow('80 characters')
  })

  it('retry delays follow the backoff', () => {
    expect(retryDelayMs({ attempts: 3, backoff: 'fixed', delay: 2 }, 3)).toBe(2000)
    expect(retryDelayMs({ attempts: 4, backoff: 'exponential', delay: 2 }, 3)).toBe(8000)
  })
})

if (reachable) {
  queueContract('@temenosjs/sqs', async () => {
    const { provider, stop } = await open()
    return { provider, stop, features: { cancel: false } }
  })
}
