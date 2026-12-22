// What a request sees while Redis is away (ADR-155). The app talks to Redis through a small TCP
// proxy, so a test can cut the connection or stop answering without stopping the Redis others use.
import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { RedisClient, type Socket } from 'bun'
import { createApp, job, queue } from 'temenos'
import { bullmq } from '../src'

const URL_ = new URL(process.env.TEST_REDIS_URL ?? 'redis://localhost:6379')
const admin = new RedisClient(URL_.href, { enableOfflineQueue: false })
const reachable = await admin.connect().then(
  () => true,
  () => false,
)

type Link = { peer?: Socket<Link> | undefined; waiting: Uint8Array[] }

/** A TCP proxy to Redis that can be cut (`down`), hung (`frozen`) and brought back (`up`). */
async function proxy() {
  const open = new Set<Socket<Link>>()
  let frozen = false
  const listen = (port: number) =>
    Bun.listen<Link>({
      hostname: '127.0.0.1',
      port,
      socket: {
        async open(client) {
          client.data = { waiting: [] }
          open.add(client)
          const upstream = await Bun.connect<Link>({
            hostname: URL_.hostname,
            port: Number(URL_.port || 6379),
            data: { peer: client, waiting: [] },
            socket: {
              data: (_s, chunk) => void client.write(chunk),
              close: () => void client.end(),
            },
          })
          client.data.peer = upstream
          for (const chunk of client.data.waiting.splice(0)) upstream.write(chunk)
        },
        data(client, chunk) {
          if (frozen) return
          if (client.data.peer) client.data.peer.write(chunk)
          else client.data.waiting.push(new Uint8Array(chunk))
        },
        close(client) {
          open.delete(client)
          client.data.peer?.end()
        },
      },
    })
  let server: ReturnType<typeof listen> | undefined = listen(0)
  const port = server.port
  return {
    url: `redis://127.0.0.1:${port}`,
    down() {
      server?.stop(true)
      server = undefined
      for (const socket of open) socket.terminate()
    },
    up() {
      server ??= listen(port)
    },
    freeze() {
      frozen = true
    },
  }
}

const PREFIX = `tout${Math.random().toString(36).slice(2, 8)}`
const running: { stop(force?: boolean): unknown }[] = []

async function start(options: { timeout?: number } = {}) {
  const redis = await proxy()
  const seen: number[] = []
  const work = job('count', (p: { n: number }) => void seen.push(p.n))
  const app = createApp({ logger: { level: 'silent' }, ops: { metrics: true } })
    .use(bullmq({ url: redis.url, prefix: PREFIX, ...options }))
    .use(work)
    .post('/add/:n', async ({ params }) => {
      try {
        await queue.add(work, { n: Number(params.n) })
        return 'queued'
      } catch (error) {
        return `failed: ${(error as Error).message}`
      }
    })
    .listen(0)
  running.push(app)
  const base = `http://localhost:${app.server?.port}`
  const add = async (n: number) => {
    const started = performance.now()
    const res = await fetch(`${base}/add/${n}`, {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
    })
    return { text: await res.text(), ms: performance.now() - started }
  }
  expect((await add(1)).text).toBe('queued')
  // the first job ran, so the workers are connected and the outage does not hit a start
  expect(await until(() => seen.length === 1)).toBe(true)
  return { redis, seen, add, base }
}

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms
  while (Date.now() < end && !check()) await Bun.sleep(50)
  return check()
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
  const keys = (await admin.send('KEYS', [`${PREFIX}:*`])) as string[]
  if (keys.length) await admin.del(...keys)
})
afterAll(() => admin.close())

describe.skipIf(!reachable)('@temenosjs/bullmq while Redis is away (ADR-155)', () => {
  it('queue.add fails after the timeout, and the job it refused never runs later', async () => {
    const { redis, seen, add } = await start({ timeout: 300 })
    redis.down()
    const refused = await add(2)
    expect(refused.text).toStartWith('failed: bullmq: ')
    expect(refused.ms).toBeLessThan(1500)
    redis.up()
    // the workers and `add` both come back on their own
    expect(await until(() => seen.length > 1, 1)).toBe(false)
    let text = ''
    for (let i = 0; i < 40 && text !== 'queued'; i++) text = (await add(3)).text
    expect(text).toBe('queued')
    expect(await until(() => seen.includes(3))).toBe(true)
    // sent once Redis was back, a refused job would run beside the retry its caller made
    expect(seen).toEqual([1, 3])
  }, 30_000)

  it('waits out an outage shorter than the timeout', async () => {
    const { redis, seen, add } = await start({ timeout: 3000 })
    redis.down()
    const adding = add(2)
    await Bun.sleep(200)
    redis.up()
    expect((await adding).text).toBe('queued')
    expect(await until(() => seen.includes(2))).toBe(true)
  }, 30_000)

  it('gives up on a Redis that accepts the connection and does not answer', async () => {
    const { redis, add, base } = await start({ timeout: 300 })
    redis.freeze()
    const refused = await add(2)
    expect(refused.text).toStartWith('failed: ')
    expect(refused.ms).toBeLessThan(1500)
    expect((await fetch(`${base}/ready`)).status).toBe(503)
  }, 30_000)
})
