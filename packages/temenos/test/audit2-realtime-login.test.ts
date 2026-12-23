import { afterEach, describe, expect, it } from 'bun:test'
import { Auth, createApp, defineChannel, definePlugin, realtime, routes, t } from '../src'

const notices = defineChannel('notice', t.Object({ text: t.String() }))
const running: { stop(force?: boolean): unknown }[] = []

/** Members log in with `x-member`; `x-expires-in` (ms) says when that login ends. */
const memberAuth = definePlugin({
  name: 'member-auth',
  temenos: '^1',
  provides: Auth,
  setup: ({ provide }) =>
    provide(Auth, {
      getSession(request) {
        const id = request.headers.get('x-member')
        if (!id) return null
        const left = request.headers.get('x-expires-in')
        return { user: { id }, ...(left && { expiresAt: Date.now() + Number(left) }) }
      },
    }),
})

function library() {
  const app = createApp({ logger: { level: 'silent' }, rateLimit: false })
    .use(memberAuth())
    .use(
      routes('/desk')
        .ws('/live', {
          body: t.Object({ join: t.String() }),
          channels: [notices],
          messageLimit: false,
          async message(_ws, body) {
            await realtime.join(body.join)
            return { joined: body.join }
          },
        })
        .get('/stream', ({ request }) => realtime.stream(notices, request))
        .post('/notice', async () => {
          await realtime.publish(notices, { text: 'the desk closes at six' })
          return { ok: true }
        })
        .post('/sign-out/:id', async ({ params }) => {
          await realtime.disconnect({ userId: params.id })
          return { ok: true }
        }),
    )
    .listen(0)
  running.push(app)
  return `localhost:${app.server?.port}`
}

function socket(host: string, headers: Record<string, string>) {
  const frames: { error?: { code: string }; joined?: string; event?: string }[] = []
  const ws = new WebSocket(`ws://${host}/desk/live`, { headers } as never)
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)))
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.onclose = (e) => resolve({ code: e.code, reason: e.reason })
  })
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('refused'))
  })
  return { ws, frames, closed, opened }
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, Bun.sleep(ms).then(() => 'still open' as const)])

async function stream(host: string, headers: Record<string, string>) {
  const response = await fetch(`http://${host}/desk/stream`, { headers })
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  let text = ''
  const done = (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) return 'ended' as const
      text += new TextDecoder().decode(chunk.value)
    }
  })()
  return { done, text: () => text, cancel: () => reader.cancel().catch(() => {}) }
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
})

describe('a connection ends with its login', () => {
  it('a socket is closed when the login it was opened with expires', async () => {
    const host = library()
    const ada = socket(host, { 'x-member': 'ada', 'x-expires-in': '300' })
    const bob = socket(host, { 'x-member': 'bob' })
    await ada.opened
    await bob.opened
    expect(await within(ada.closed, 2000)).toEqual({ code: 1008, reason: 'login expired' })
    await fetch(`http://${host}/desk/notice`, { method: 'POST', headers: { 'x-member': 'bob' } })
    await Bun.sleep(50)
    expect(ada.frames).toEqual([])
    expect(bob.frames.map((f) => f.event)).toEqual(['notice'])
    expect(await within(bob.closed, 100)).toBe('still open')
    bob.ws.close()
  })

  it('a stream ends when the login it was opened with expires', async () => {
    const host = library()
    const ada = await stream(host, { 'x-member': 'ada', 'x-expires-in': '300' })
    const bob = await stream(host, { 'x-member': 'bob' })
    expect(await within(ada.done, 2000)).toBe('ended')
    expect(await within(bob.done, 100)).toBe('still open')
    await bob.cancel()
  })

  it("realtime.disconnect() closes that user's sockets and streams, and nobody else's", async () => {
    const host = library()
    const ada = socket(host, { 'x-member': 'ada' })
    const adaToo = socket(host, { 'x-member': 'ada' })
    const bob = socket(host, { 'x-member': 'bob' })
    await Promise.all([ada.opened, adaToo.opened, bob.opened])
    const adaStream = await stream(host, { 'x-member': 'ada' })
    const bobStream = await stream(host, { 'x-member': 'bob' })
    const answer = await fetch(`http://${host}/desk/sign-out/ada`, {
      method: 'POST',
      headers: { 'x-member': 'bob' },
    })
    expect(answer.status).toBe(201)
    expect(await within(ada.closed, 2000)).toEqual({ code: 1008, reason: 'logged out' })
    expect(await within(adaToo.closed, 2000)).toEqual({ code: 1008, reason: 'logged out' })
    expect(await within(adaStream.done, 2000)).toBe('ended')
    expect(await within(bob.closed, 100)).toBe('still open')
    expect(await within(bobStream.done, 100)).toBe('still open')
    bob.ws.close()
    await bobStream.cancel()
  })
})

describe('limits of one user and one connection', () => {
  it('a connection can be in 100 rooms at a time', async () => {
    const host = library()
    const ada = socket(host, { 'x-member': 'ada' })
    await ada.opened
    for (let i = 0; i <= 100; i++) ada.ws.send(JSON.stringify({ join: `shelf-${i}` }))
    for (let waited = 0; ada.frames.length < 101 && waited < 3000; waited += 10) await Bun.sleep(10)
    expect(ada.frames[99]?.joined).toBe('shelf-99')
    expect(ada.frames[100]?.error?.code).toBe('TOO_MANY_ROOMS')
    ada.ws.close()
  })

  it('one user can hold 100 sockets open on an instance; closing one makes room', async () => {
    const host = library()
    const open = Array.from({ length: 100 }, () => socket(host, { 'x-member': 'ada' }))
    await Promise.all(open.map((s) => s.opened))
    const extra = socket(host, { 'x-member': 'ada' })
    expect(await within(extra.closed, 2000)).toEqual({
      code: 1008,
      reason: 'too many connections',
    })
    expect(extra.frames[0]?.error?.code).toBe('TOO_MANY_CONNECTIONS')
    const bob = socket(host, { 'x-member': 'bob' })
    await bob.opened
    open[0]?.ws.close()
    await open[0]?.closed
    await Bun.sleep(50)
    const next = socket(host, { 'x-member': 'ada' })
    await next.opened
    expect(await within(next.closed, 200)).toBe('still open')
    for (const s of [...open, bob, next]) s.ws.close()
  })
})
