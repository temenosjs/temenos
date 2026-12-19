import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { RedisClient } from 'bun'
import { createApp, defineChannel, realtime, routes, t, tenantFromHeader } from 'temenos'
import { redis } from '../src'

const URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379'
const admin = new RedisClient(URL, { enableOfflineQueue: false })
const reachable = await admin.connect().then(
  () => true,
  () => false,
)
if (!reachable) console.warn('redis realtime tests skipped: run `docker compose up -d redis`')

const PREFIX = `rt${Math.random().toString(36).slice(2, 8)}:`
const loanUpdates = defineChannel(
  'loan-updates',
  t.Object({ loanId: t.String(), status: t.String() }),
)
const running: { stop(force?: boolean): unknown }[] = []

/** One instance of the library app: a stream route and a route that publishes. */
function instance(options: Parameters<typeof redis>[0] = {}) {
  const app = createApp({ logger: { level: 'silent' }, tenant: tenantFromHeader('x-tenant') })
    .use(redis({ url: URL, prefix: PREFIX, ...options }))
    .use(
      routes('/loans', { public: true })
        .get('/updates', ({ request }) => realtime.stream(loanUpdates, request))
        .post('/:id/return', async ({ params, query }) => {
          await realtime.publish(
            loanUpdates,
            { loanId: params.id, status: 'returned' },
            query.tenant ? { to: { tenantId: query.tenant } } : {},
          )
          return { ok: true }
        }),
    )
    .listen(0)
  running.push(app)
  const url = `http://localhost:${app.server?.port}`
  return {
    open: (headers: Record<string, string> = {}) =>
      fetch(`${url}/loans/updates`, { headers }).then(listen),
    send: (id: string, tenant?: string) =>
      fetch(`${url}/loans/${id}/return${tenant ? `?tenant=${tenant}` : ''}`, { method: 'POST' }),
  }
}

/** Reads a stream's text as it arrives. */
function listen(response: Response) {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let text = ''
  void (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) return
      text += decoder.decode(chunk.value)
    }
  })()
  return {
    get text() {
      return text
    },
    ids: () => [...text.matchAll(/id: (\S+)\nevent: loan-updates\ndata: (.*)\n/g)],
    async until(part: string, ms = 2000) {
      for (let waited = 0; !text.includes(part) && waited < ms; waited += 10) await Bun.sleep(10)
      return text.includes(part)
    },
    cancel: () => reader.cancel().catch(() => {}),
  }
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
  if (reachable) {
    const keys = (await admin.send('KEYS', [`${PREFIX}*`])) as string[]
    if (keys.length) await admin.del(...keys)
  }
})
afterAll(() => admin.close())

describe.skipIf(!reachable)('@temenosjs/redis realtime', () => {
  it('a message published on one instance reaches streams on every instance', async () => {
    const a = instance()
    const b = instance()
    const onA = await a.open()
    const onB = await b.open()
    await onA.until('retry')
    await onB.until('retry')
    expect((await b.send('1')).status).toBe(201)
    expect(await onA.until('"loanId":"1"')).toBe(true)
    expect(await onB.until('"loanId":"1"')).toBe(true)
    // delivered once per stream, not once per instance
    await Bun.sleep(50)
    expect(onA.ids()).toHaveLength(1)
    expect(onB.ids()).toHaveLength(1)
    await onA.cancel()
    await onB.cancel()
  })

  it('a tenant target reaches only that tenant, across instances', async () => {
    const a = instance()
    const b = instance()
    const north = await a.open({ 'x-tenant': 'north' })
    const south = await a.open({ 'x-tenant': 'south' })
    await north.until('retry')
    await south.until('retry')
    await b.send('2', 'north')
    expect(await north.until('"loanId":"2"')).toBe(true)
    await Bun.sleep(50)
    expect(south.text).not.toContain('"loanId":"2"')
    await north.cancel()
    await south.cancel()
  })

  it('a browser that reconnects with Last-Event-ID gets what it missed, from any instance', async () => {
    const a = instance()
    const b = instance()
    const first = await a.open()
    await first.until('retry')
    await b.send('3')
    expect(await first.until('"loanId":"3"')).toBe(true)
    const lastId = first.ids()[0]?.[1] as string
    await first.cancel()
    // published while the browser was away
    await b.send('4')
    await b.send('5')
    const again = await b.open({ 'last-event-id': lastId })
    expect(await again.until('"loanId":"5"')).toBe(true)
    expect(again.ids().map((m) => JSON.parse(m[2] as string).loanId)).toEqual(['4', '5'])
    await again.cancel()
  })

  it('an unknown Last-Event-ID replays nothing', async () => {
    const a = instance()
    await a.send('6')
    const live = await a.open({ 'last-event-id': 'not-a-kept-id' })
    await live.until('retry')
    await Bun.sleep(50)
    expect(live.ids()).toHaveLength(0)
    await live.cancel()
  })

  it('keeps the last 100 messages of a channel for 5 minutes', async () => {
    const a = instance()
    for (let i = 0; i < 105; i++) await a.send(`n${i}`)
    const key = `${PREFIX}temenos:realtime:recent:loan-updates`
    expect(await admin.send('LLEN', [key])).toBe(100)
    const ttl = (await admin.send('TTL', [key])) as number
    expect(ttl).toBeGreaterThan(290)
    expect(ttl).toBeLessThanOrEqual(300)
  })

  it('reconnects a dropped subscriber and hands the streams what was sent meanwhile', async () => {
    const a = instance()
    const b = instance()
    const live = await a.open()
    await live.until('retry')
    await b.send('7')
    expect(await live.until('"loanId":"7"')).toBe(true)
    // drop every subscriber connection, then publish before they are back
    await admin.send('CLIENT', ['KILL', 'TYPE', 'pubsub'])
    await b.send('8')
    expect(await live.until('"loanId":"8"', 4000)).toBe(true)
    await b.send('9')
    expect(await live.until('"loanId":"9"', 4000)).toBe(true)
    const seen = live.ids().map((m) => JSON.parse(m[2] as string).loanId)
    expect(seen).toEqual(['7', '8', '9'])
    await live.cancel()
  })

  it('stops listening to a channel when its last stream closes', async () => {
    const a = instance()
    const live = await a.open()
    await live.until('retry')
    const channel = `${PREFIX}temenos:realtime:loan-updates`
    const count = async () =>
      ((await admin.send('PUBSUB', ['NUMSUB', channel])) as [string, number])[1]
    expect(await count()).toBe(1)
    await live.cancel()
    for (let i = 0; i < 100 && (await count()) > 0; i++) await Bun.sleep(10)
    expect(await count()).toBe(0)
  })
})

describe('@temenosjs/redis realtime without Redis', () => {
  it('optional and unreachable: messages still reach this instance, and replay works', async () => {
    const a = instance({ url: 'redis://localhost:1', optional: true, timeout: 100 })
    const live = await a.open()
    await live.until('retry')
    await a.send('10')
    expect(await live.until('"loanId":"10"')).toBe(true)
    const lastId = live.ids()[0]?.[1] as string
    await live.cancel()
    await a.send('11')
    const again = await a.open({ 'last-event-id': lastId })
    expect(await again.until('"loanId":"11"')).toBe(true)
    expect(again.text).not.toContain('"loanId":"10"')
    await again.cancel()
  })
})

describe.skipIf(!reachable)('redis realtime: rooms and presence across instances', () => {
  const chat = defineChannel('room-message', t.Object({ from: t.String(), text: t.String() }))

  /** One instance of a chat app: sockets join the room in the path; `?as=` is the user. */
  function chatInstance() {
    const app = createApp({ logger: { level: 'silent' } })
      .use(redis({ url: URL, prefix: PREFIX }))
      .use(
        routes('/rooms', { public: true })
          .ws('/:room', {
            channels: [chat],
            presence: true,
            open: (ws) => realtime.join(ws.data.params.room),
            message: async (ws, body) => {
              await realtime.publish(chat, body as never, { to: { room: ws.data.params.room } })
            },
          })
          .get('/:room/online', ({ params }) => realtime.online(params.room)),
      )
      .listen(0)
    running.push(app)
    return app.server?.port as number
  }

  function socket(port: number, path: string) {
    const frames: Array<{ event?: string; data?: unknown }> = []
    const ws = new WebSocket(`ws://localhost:${port}${path}`)
    ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)))
    const opened = new Promise((resolve) => {
      ws.onopen = resolve
    })
    return {
      opened,
      frames,
      ws,
      async until(test: () => boolean) {
        for (let i = 0; i < 300 && !test(); i++) await Bun.sleep(10)
        return test()
      },
    }
  }

  it('a room message and presence reach the sockets on the other instance', async () => {
    const one = chatInstance()
    const two = chatInstance()
    const ada = socket(one, '/rooms/42')
    await ada.opened
    await ada.until(() => ada.frames.some((f) => f.event === 'presence'))
    const bob = socket(two, '/rooms/42')
    await bob.opened
    // a public socket has no user, so only the room message is checked here
    await Bun.sleep(100)
    ada.ws.send(JSON.stringify({ from: 'ada', text: 'hi' }))
    expect(await bob.until(() => bob.frames.some((f) => f.event === 'room-message'))).toBe(true)
  })

  it('presence entries live in Redis: both instances see the same list; leaving updates it', async () => {
    const { redisRealtime } = await import('../src/realtime')
    const client = new RedisClient(URL)
    await client.connect()
    const logger = { warn() {}, info() {}, error() {}, debug() {} } as never
    const a = redisRealtime({ url: URL, client, prefix: PREFIX, timeout: 1000, logger })
    const b = redisRealtime({ url: URL, client, prefix: PREFIX, timeout: 1000, logger })
    const presence = (p: typeof a) => p.presence as NonNullable<typeof a.presence>
    expect(await presence(a).add('club', 'ada', 'c1', 60)).toBe(true)
    expect(await presence(b).add('club', 'ada', 'c2', 60)).toBe(false)
    expect(await presence(b).add('club', 'bob', 'c3', 60)).toBe(true)
    expect(await presence(a).list('club')).toEqual(['ada', 'bob'])
    expect(await presence(a).remove('club', 'ada', 'c1')).toBe(false)
    expect(await presence(b).remove('club', 'ada', 'c2')).toBe(true)
    expect(await presence(b).list('club')).toEqual(['bob'])
    // an entry that is not refreshed goes away by itself (a crashed instance)
    expect(await presence(a).add('club', 'cy', 'c4', 0.05)).toBe(true)
    await Bun.sleep(80)
    expect(await presence(a).list('club')).toEqual(['bob'])
    expect(await presence(a).add('club', 'cy', 'c5', 60)).toBe(true)
    a.close()
    b.close()
    client.close()
  })
})
