import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { RedisClient } from 'bun'
import {
  Auth,
  createApp,
  currentUser,
  defineChannel,
  definePlugin,
  realtime,
  routes,
  t,
  tenantFromHeader,
} from 'temenos'
import { redis } from '../src'

const URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379'
const admin = new RedisClient(URL, { enableOfflineQueue: false })
const reachable = await admin.connect().then(
  () => true,
  () => false,
)
if (!reachable) console.warn('redis realtime tests skipped: run `docker compose up -d redis`')

const PREFIX = `rt${Math.random().toString(36).slice(2, 8)}:`
const clubMessages = defineChannel('club-message', t.Object({ from: t.String(), text: t.String() }))
const running: { stop(force?: boolean): unknown }[] = []

const memberAuth = definePlugin({
  name: 'member-auth',
  temenos: '^1',
  provides: Auth,
  setup: ({ provide }) =>
    provide(Auth, {
      getSession(request) {
        const id = request.headers.get('x-member')
        return id ? { user: { id } } : null
      },
    }),
})

/** One instance of a book club app: sockets name the room in a message; the tenant is optional. */
function instance() {
  const app = createApp({
    logger: { level: 'silent' },
    rateLimit: false,
    tenant: tenantFromHeader('x-tenant'),
  })
    .use(redis({ url: URL, prefix: PREFIX }))
    .use(memberAuth())
    .use(
      routes('/clubs')
        .ws('/live', {
          body: t.Object({ type: t.String(), room: t.String(), text: t.Optional(t.String()) }),
          channels: [clubMessages],
          presence: true,
          async message(_ws, body) {
            if (body.type === 'join') {
              await realtime.join(body.room)
              return { joined: body.room }
            }
            await realtime.publish(
              clubMessages,
              { from: String(currentUser()?.id), text: body.text ?? '' },
              { to: { room: body.room } },
            )
            return undefined
          },
        })
        .get('/online', ({ query }) => realtime.online(String(query.room)))
        .get('/stream', ({ request, query }) =>
          realtime.stream(clubMessages, request, { room: String(query.room) }),
        )
        .post('/sign-out/:id', async ({ params, query }) => {
          await realtime.disconnect({
            userId: params.id,
            ...(query.tenant && { tenantId: String(query.tenant) }),
          })
          return { ok: true }
        }),
    )
    .listen(0)
  running.push(app)
  return `localhost:${app.server?.port}`
}

type Frame = { joined?: string; event?: string; data?: { from?: string; userId?: string } }

function socket(host: string, headers: Record<string, string>) {
  const frames: Frame[] = []
  const ws = new WebSocket(`ws://${host}/clubs/live`, { headers } as never)
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)))
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.onclose = (e) => resolve({ code: e.code, reason: e.reason })
  })
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('refused'))
  })
  return {
    ws,
    frames,
    closed,
    opened,
    send: (message: unknown) => ws.send(JSON.stringify(message)),
    async until(test: (frame: Frame) => boolean, ms = 2000) {
      for (let waited = 0; !frames.some(test) && waited < ms; waited += 10) await Bun.sleep(10)
      return frames.some(test)
    },
  }
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, Bun.sleep(ms).then(() => 'still open' as const)])

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
  if (reachable) {
    const keys = (await admin.send('KEYS', [`${PREFIX}*`])) as string[]
    if (keys.length) await admin.del(...keys)
  }
})
afterAll(() => admin.close())

describe.skipIf(!reachable)('@temenosjs/redis realtime: rooms and tenants across instances', () => {
  it('a room joined without a tenant is never a room of a tenant, on any instance', async () => {
    const one = instance()
    const two = instance()
    const ada = socket(one, { 'x-member': 'ada', 'x-tenant': 't1' })
    await ada.opened
    ada.send({ type: 'join', room: '42' })
    expect(await ada.until((f) => f.joined === '42')).toBe(true)

    const guest = socket(two, { 'x-member': 'guest' })
    await guest.opened
    for (const room of ['t1/42', '/42', 't1//42']) {
      guest.send({ type: 'join', room })
      expect(await guest.until((f) => f.joined === room)).toBe(true)
    }
    const stream = await fetch(`http://${two}/clubs/stream?room=t1/42`, {
      headers: { 'x-member': 'guest' },
    })
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader()
    let text = ''
    void (async () => {
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
        if (chunk.done) return
        text += new TextDecoder().decode(chunk.value)
      }
    })()

    guest.send({ type: 'say', room: 't1/42', text: 'from outside' })
    ada.send({ type: 'say', room: '42', text: 'for the club' })
    expect(await ada.until((f) => f.data?.from === 'ada')).toBe(true)
    expect(await guest.until((f) => f.data?.from === 'guest')).toBe(true)
    await Bun.sleep(100)
    expect(ada.frames.filter((f) => JSON.stringify(f).includes('guest'))).toEqual([])
    expect(guest.frames.filter((f) => JSON.stringify(f).includes('ada'))).toEqual([])
    expect(text).toContain('from outside')
    expect(text).not.toContain('for the club')

    const inTenant = await fetch(`http://${two}/clubs/online?room=42`, {
      headers: { 'x-member': 'ada', 'x-tenant': 't1' },
    })
    expect(await inTenant.json()).toEqual(['ada'])
    const outside = await fetch(`http://${one}/clubs/online?room=t1/42`, {
      headers: { 'x-member': 'guest' },
    })
    expect(await outside.json()).toEqual(['guest'])

    // what was kept for a reconnecting browser is kept apart as well
    const keys = (await admin.send('KEYS', [`${PREFIX}*recent:club-message@*`])) as string[]
    expect(keys.sort()).toEqual(
      [
        `${PREFIX}temenos:realtime:recent:club-message@/t1/42`,
        `${PREFIX}temenos:realtime:recent:club-message@t1/42`,
      ].sort(),
    )
    await reader.cancel()
    ada.ws.close()
    guest.ws.close()
  })

  it("realtime.disconnect() closes the user's connections on every instance", async () => {
    const one = instance()
    const two = instance()
    const ada = socket(one, { 'x-member': 'ada', 'x-tenant': 't1' })
    const adaElsewhere = socket(two, { 'x-member': 'ada', 'x-tenant': 't2' })
    const bob = socket(one, { 'x-member': 'bob', 'x-tenant': 't1' })
    await Promise.all([ada.opened, adaElsewhere.opened, bob.opened])
    const stream = await fetch(`http://${one}/clubs/stream?room=42`, {
      headers: { 'x-member': 'ada', 'x-tenant': 't1' },
    })
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader()
    const ended = (async () => {
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
        if (chunk.done) return 'ended' as const
      }
    })()

    // only the connections in one tenant
    await fetch(`http://${two}/clubs/sign-out/ada?tenant=t1`, {
      method: 'POST',
      headers: { 'x-member': 'staff' },
    })
    expect(await within(ada.closed, 2000)).toEqual({ code: 1008, reason: 'logged out' })
    expect(await within(ended, 2000)).toBe('ended')
    expect(await within(adaElsewhere.closed, 150)).toBe('still open')
    expect(await within(bob.closed, 50)).toBe('still open')

    // every connection of the user
    await fetch(`http://${one}/clubs/sign-out/ada`, {
      method: 'POST',
      headers: { 'x-member': 'staff' },
    })
    expect(await within(adaElsewhere.closed, 2000)).toEqual({ code: 1008, reason: 'logged out' })
    expect(await within(bob.closed, 100)).toBe('still open')
    bob.ws.close()
  })
})
