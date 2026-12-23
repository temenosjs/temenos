import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import { RedisClient } from 'bun'
import { commands, script } from '../src/commands'

const URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379'
const client = new RedisClient(URL, { enableOfflineQueue: false })
const reachable = await client.connect().then(
  () => true,
  () => false,
)
if (!reachable) console.warn('redis script tests skipped: run `docker compose up -d redis`')
afterAll(() => client.close())

const never = () => new Promise<never>(() => {})
const messageOf = (work: Promise<unknown>) =>
  work.then(
    () => 'answered',
    (error: Error) => error.message,
  )

describe('commands()', () => {
  it('sends what one turn of the event loop asked for together and in order', async () => {
    const run = commands(1000)
    const sent: number[] = []
    const all = [1, 2, 3].map((n) =>
      run(async () => {
        sent.push(n)
        return n * 2
      }),
    )
    await Promise.resolve()
    expect(sent).toEqual([])
    expect(await Promise.all(all)).toEqual([2, 4, 6])
    expect(sent).toEqual([1, 2, 3])
    expect(await run(async () => 'later')).toBe('later')
  })

  it('fails each command that is not answered in time, and only those', async () => {
    const run = commands(60)
    const started = performance.now()
    const first = messageOf(run(never))
    const answered = run(async () => 'here')
    await Bun.sleep(30)
    const second = messageOf(run(never))
    const slow = messageOf(run(() => Bun.sleep(20)))
    expect(await answered).toBe('here')
    expect(await first).toBe('redis: no answer within 60 ms')
    expect(performance.now() - started).toBeLessThan(88)
    expect(await slow).toBe('answered')
    expect(await second).toBe('redis: no answer within 60 ms')
    expect(performance.now() - started).toBeGreaterThanOrEqual(88)
    // and it goes on after everything timed out
    expect(await messageOf(run(never))).toBe('redis: no answer within 60 ms')
    expect(await run(async () => 1)).toBe(1)
  })

  it('an answer after the time is up changes nothing', async () => {
    const run = commands(20)
    const late = messageOf(run(() => Bun.sleep(40)))
    expect(await late).toBe('redis: no answer within 20 ms')
    const next = run(() => Bun.sleep(10).then(() => 'next'))
    await Bun.sleep(30)
    expect(await next).toBe('next')
  })

  it('passes on an error, thrown or rejected, and still sends the rest', async () => {
    const run = commands(1000)
    const all = await Promise.all([
      messageOf(
        run(() => {
          throw new Error('closed')
        }),
      ),
      messageOf(run(() => Promise.reject(new Error('refused')))),
      messageOf(run(async () => 1)),
    ])
    expect(all).toEqual(['closed', 'refused', 'answered'])
  })
})

describe.skipIf(!reachable)('script()', () => {
  it('sends the hash, and the text only when the server does not know it', async () => {
    const add = script(`return ARGV[1] .. ':' .. KEYS[1] .. ':${crypto.randomUUID()}'`)
    const send = spyOn(client, 'send')
    try {
      expect(await add(client, ['k'], ['a'])).toStartWith('a:k:')
      expect(send.mock.calls.map(([name]) => name)).toEqual(['EVALSHA', 'EVAL'])
      send.mockClear()
      expect(await add(client, ['k'], ['b'])).toStartWith('b:k:')
      expect(send.mock.calls.map(([name]) => name)).toEqual(['EVALSHA'])
    } finally {
      send.mockRestore()
    }
  })

  it('an error of the script itself is not tried again', async () => {
    const fails = script(`redis.call('INCR', KEYS[1]) return redis.error_reply('no such book')`)
    const key = `t:${crypto.randomUUID()}`
    expect(await messageOf(fails(client, [key], []))).toContain('no such book')
    expect(await messageOf(fails(client, [key], []))).toContain('no such book')
    expect(Number(await client.get(key))).toBe(2)
    await client.del(key)
  })

  it('a user who may not run EVALSHA gets the text, without asking each time', async () => {
    const asked: string[] = []
    const limited = {
      send: async (name: string) => {
        asked.push(name)
        if (name === 'EVALSHA')
          throw new Error("NOPERM User app has no permissions to run the 'evalsha' command")
        return 1
      },
    } as unknown as RedisClient
    const one = script('return 1')
    await one(limited, [], [])
    await one(limited, [], [])
    expect(asked).toEqual(['EVALSHA', 'EVAL', 'EVAL'])
  })
})
