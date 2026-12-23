import { afterEach, describe, expect, it } from 'bun:test'
import { connect as connectNet } from 'node:net'
import {
  Auth,
  createApp,
  currentTenant,
  currentUser,
  defineChannel,
  definePlugin,
  errors,
  Realtime,
  realtime,
  routes,
  runWithContext,
  t,
  tenantFromHeader,
} from '../src'
import { shutdown } from '../src/elysia/shutdown'
import { renderAppMetrics } from '../src/metrics'
import { registryOf } from '../src/plugins/registry'

const LoanError = errors({ NOT_ON_LOAN: [409, 'The book is not on loan'] })
const loanUpdates = defineChannel(
  'loan-updates',
  t.Object({ loanId: t.String(), status: t.String() }),
)

/** Logs in from `x-member` (header) or a `member` cookie; members of the staff have the role. */
const memberAuth = definePlugin({
  name: 'member-auth',
  temenos: '^1',
  provides: Auth,
  setup: ({ provide }) =>
    provide(Auth, {
      cookieBased: true,
      async getSession(request: Request) {
        const id =
          request.headers.get('x-member') ??
          /member=(\w+)/.exec(request.headers.get('cookie') ?? '')?.[1]
        return id ? { user: { id, role: id.startsWith('staff') ? 'staff' : 'member' } } : null
      },
    } as never),
})()

const running: { stop(force?: boolean): unknown }[] = []
afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
})

function library() {
  const app = createApp({ logger: { level: 'silent' }, tenant: tenantFromHeader('x-tenant') })
    .use(memberAuth)
    .use(
      // a module's `errors` document its HTTP answers; a socket throws them the same way
      routes('/loans')
        .ws('/live', {
          body: t.Object({ type: t.String(), loanId: t.Optional(t.String()) }),
          channels: [loanUpdates],
          messageLimit: { max: 5, per: '10s' },
          open(ws) {
            ws.send(JSON.stringify({ hello: currentUser()?.id, tenant: currentTenant() }))
          },
          async message(ws, body) {
            if (body.type === 'whoami') return { me: currentUser()?.id, tenant: currentTenant() }
            if (body.type === 'return') {
              await realtime.publish(
                loanUpdates,
                { loanId: body.loanId ?? '?', status: 'returned' },
                { to: { userId: currentUser()?.id as string } },
              )
              return { ok: true }
            }
            if (body.type === 'refuse') throw LoanError.NOT_ON_LOAN()
            if (body.type === 'crash') throw new Error('database password is hunter2')
            ws.send(JSON.stringify({ echo: body.type }))
          },
        })
        .ws('/desk', { role: 'staff', open: (ws) => void ws.send('desk open') })
        .post('/:id/overdue', async ({ params }) => {
          await realtime.publish(loanUpdates, { loanId: params.id, status: 'overdue' })
          return { ok: true }
        }),
    )
    .use(
      routes('/test').post(
        '/publish',
        async ({ body }) => {
          await realtime.publish(
            loanUpdates,
            { loanId: body.loanId, status: 'sent' },
            body.to ? { to: body.to } : {},
          )
          return { ok: true }
        },
        {
          body: t.Object({
            loanId: t.String(),
            to: t.Optional(
              t.Object({
                userId: t.Optional(t.String()),
                tenantId: t.Optional(t.String()),
                allTenants: t.Optional(t.Boolean()),
              }),
            ),
          }),
        },
      ),
    )
    .use(
      routes('/catalog', { public: true }).ws('/browse', {
        messageLimit: false,
        message: () => ({ public: true, user: currentUser()?.id ?? null }),
      }),
    )
    .listen(0)
  running.push(app)
  return { app, port: app.server?.port as number }
}

/** A WebSocket client that collects what it hears. */
function connect(port: number, path: string, headers: Record<string, string> = {}) {
  const frames: string[] = []
  let closed: { code: number; reason: string } | undefined
  let failed = false
  const ws = new WebSocket(`ws://localhost:${port}${path}`, { headers } as never)
  const opened = new Promise<boolean>((resolve) => {
    ws.onopen = () => resolve(true)
    ws.onerror = () => {
      failed = true
      resolve(false)
    }
  })
  ws.onmessage = (e) => frames.push(String(e.data))
  ws.onclose = (e) => {
    closed = { code: e.code, reason: e.reason }
  }
  const json = () => frames.flatMap((f) => (f.startsWith('{') ? [JSON.parse(f)] : []))
  return {
    opened,
    frames,
    json,
    send: (value: unknown) => ws.send(typeof value === 'string' ? value : JSON.stringify(value)),
    close: () => ws.close(),
    get closed() {
      return closed
    },
    get failed() {
      return failed
    },
    async until(test: (frames: unknown[]) => boolean, ms = 2000) {
      for (let waited = 0; !test(json()) && waited < ms; waited += 10) await Bun.sleep(10)
      return test(json())
    },
    async untilClosed(ms = 2000) {
      for (let waited = 0; !closed && waited < ms; waited += 10) await Bun.sleep(10)
      return closed
    },
  }
}

const upgradeHeaders = {
  upgrade: 'websocket',
  connection: 'Upgrade',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'sec-websocket-version': '13',
}

describe('WebSocket routes: who may connect', () => {
  it('refuses a socket without a login (401), like any route', async () => {
    const { port } = library()
    const res = await fetch(`http://localhost:${port}/loans/live`, { headers: upgradeHeaders })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { code: string }).code).toBe('UNAUTHORIZED')
  })

  it('refuses a member without the role (403); lets the staff in', async () => {
    const { port } = library()
    const member = await fetch(`http://localhost:${port}/loans/desk`, {
      headers: { ...upgradeHeaders, 'x-member': 'ada' },
    })
    expect(member.status).toBe(403)
    const staff = connect(port, '/loans/desk', { 'x-member': 'staff1' })
    expect(await staff.opened).toBe(true)
    for (let i = 0; i < 100 && staff.frames.length === 0; i++) await Bun.sleep(10)
    expect(staff.frames).toEqual(['desk open'])
    staff.close()
  })

  it('a public socket needs no login', async () => {
    const { port } = library()
    const anon = connect(port, '/catalog/browse')
    expect(await anon.opened).toBe(true)
    anon.send({ any: 'thing' })
    expect(await anon.until((f) => f.length === 1)).toBe(true)
    expect(anon.json()).toEqual([{ public: true, user: null }])
    anon.close()
  })

  it('refuses a cross-site page that rides the login cookie (403), allows the same site', async () => {
    const { port } = library()
    const cross = await fetch(`http://localhost:${port}/loans/live`, {
      headers: { ...upgradeHeaders, cookie: 'member=ada', origin: 'https://evil.example' },
    })
    expect(cross.status).toBe(403)
    expect(((await cross.json()) as { code: string }).code).toBe('CSRF_REJECTED')
    const same = connect(port, '/loans/live', {
      cookie: 'member=ada',
      origin: `http://localhost:${port}`,
    })
    expect(await same.opened).toBe(true)
    same.close()
  })
})

describe('WebSocket routes: messages', () => {
  it('every handler runs as the user and tenant of the upgrade; a returned value is sent', async () => {
    const { port } = library()
    const ada = connect(port, '/loans/live', { 'x-member': 'ada', 'x-tenant': 'north' })
    expect(await ada.opened).toBe(true)
    ada.send({ type: 'whoami' })
    expect(await ada.until((f) => f.length === 2)).toBe(true)
    expect(ada.json()).toEqual([
      { hello: 'ada', tenant: 'north' },
      { me: 'ada', tenant: 'north' },
    ])
    ada.close()
  })

  it('a message that does not match body gets a VALIDATION_FAILED frame; the socket stays open', async () => {
    const { port } = library()
    const ada = connect(port, '/loans/live', { 'x-member': 'ada' })
    await ada.opened
    ada.send({ nope: 1 })
    ada.send('not json')
    ada.send({ type: 'still-here' })
    expect(await ada.until((f) => f.some((x) => (x as { echo?: string }).echo))).toBe(true)
    const errorsSeen = ada.json().filter((f) => f.error)
    expect(errorsSeen).toHaveLength(2)
    expect(errorsSeen[0].error).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' })
    expect(errorsSeen[0].error.details[0].field).toBe('type')
    expect(ada.closed).toBeUndefined()
    ada.close()
  })

  it('a thrown error becomes an error frame: the module error as declared, anything else a bare 500', async () => {
    const { port } = library()
    const ada = connect(port, '/loans/live', { 'x-member': 'ada' })
    await ada.opened
    ada.send({ type: 'refuse' })
    ada.send({ type: 'crash' })
    expect(await ada.until((f) => f.filter((x) => (x as { error?: unknown }).error).length === 2))
    const [refused, crashed] = ada.json().filter((f) => f.error)
    expect(refused.error).toMatchObject({
      statusCode: 409,
      code: 'NOT_ON_LOAN',
      message: 'The book is not on loan',
    })
    expect(crashed.error).toMatchObject({ statusCode: 500, code: 'INTERNAL_SERVER_ERROR' })
    expect(JSON.stringify(crashed)).not.toContain('hunter2')
    expect(ada.closed).toBeUndefined()
    ada.close()
  })

  it('more messages than messageLimit: a RATE_LIMITED frame, then the socket is closed (1008)', async () => {
    const { port } = library()
    const ada = connect(port, '/loans/live', { 'x-member': 'ada' })
    await ada.opened
    for (let i = 0; i < 7; i++) ada.send({ type: `m${i}` })
    const closed = await ada.untilClosed()
    expect(closed?.code).toBe(1008)
    expect(ada.json().some((f) => f.error?.code === 'RATE_LIMITED')).toBe(true)
    expect(ada.json().filter((f) => f.echo)).toHaveLength(5)
  })
})

describe('WebSocket routes: messages taken straight from Bun (ADR-145)', () => {
  /** Answers each frame with what the handler saw, in the many shapes a handler may return. */
  function shelf(extra: Record<string, unknown> = {}) {
    const seen: { ws: unknown; body: unknown }[] = []
    const app = createApp({ logger: { level: 'silent' } })
      .use(
        routes('/shelf', { public: true }).ws('/socket', {
          messageLimit: false,
          ...extra,
          async message(ws, data) {
            seen.push({ ws, body: (ws as { body?: unknown }).body })
            if (data === 'slow') {
              await Bun.sleep(30)
              return 'slow done'
            }
            if (data === 'string') return 'a title'
            if (data === 'nothing') return undefined
            if (data === null) return null
            if (data === 'buffer') return Buffer.from('raw bytes')
            if (data === 'many') {
              return (function* () {
                yield { copy: 1 }
                yield { copy: 2 }
              })()
            }
            if (data === 'send') {
              ws.send({ sent: true })
              return undefined
            }
            return { got: data, type: data === null ? 'null' : typeof data }
          },
        }),
      )
      .listen(0)
    running.push(app)
    return { port: app.server?.port as number, seen }
  }

  it('reads a frame as Elysia does: JSON, numbers, booleans and null; other text stays text', async () => {
    const { port } = shelf()
    const reader = connect(port, '/shelf/socket')
    await reader.opened
    for (const frame of [
      '{"title":"Dune"}',
      '[1,2]',
      '42',
      '-1.5',
      'true',
      'false',
      'Dune',
      '{oops',
    ])
      reader.send(frame)
    expect(await reader.until((f) => f.length === 8)).toBe(true)
    expect(reader.json()).toEqual([
      { got: { title: 'Dune' }, type: 'object' },
      { got: [1, 2], type: 'object' },
      { got: 42, type: 'number' },
      { got: -1.5, type: 'number' },
      { got: true, type: 'boolean' },
      { got: false, type: 'boolean' },
      { got: 'Dune', type: 'string' },
      { got: '{oops', type: 'string' },
    ])
    reader.close()
  })

  it('sends what the handler returns as Elysia does, in the order the frames came', async () => {
    const { port } = shelf()
    const reader = connect(port, '/shelf/socket')
    await reader.opened
    for (const frame of ['string', 'nothing', 'buffer', 'many', 'send', 'null']) reader.send(frame)
    for (let i = 0; i < 200 && reader.frames.length < 6; i++) await Bun.sleep(10)
    await Bun.sleep(30)
    expect(reader.frames).toEqual([
      'a title',
      'raw bytes',
      '{"copy":1}',
      '{"copy":2}',
      '{"sent":true}',
      'null',
    ])
    reader.close()
  })

  it('a handler that waits does not hold up the next frame', async () => {
    const { port } = shelf()
    const reader = connect(port, '/shelf/socket')
    await reader.opened
    reader.send('slow')
    reader.send('string')
    for (let i = 0; i < 200 && reader.frames.length < 2; i++) await Bun.sleep(10)
    expect(reader.frames).toEqual(['a title', 'slow done'])
    reader.close()
  })

  it('gives the handler one wrapper for the socket, with the message as ws.body', async () => {
    const { port, seen } = shelf()
    const reader = connect(port, '/shelf/socket')
    await reader.opened
    reader.send({ n: 1 })
    reader.send({ n: 2 })
    expect(await reader.until((f) => f.length === 2)).toBe(true)
    expect(seen.map((s) => s.body)).toEqual([{ n: 1 }, { n: 2 }])
    expect(seen[0]?.ws).toBe(seen[1]?.ws)
    reader.close()
  })

  it("leaves a route with its own parse to Elysia's path", async () => {
    const { port } = shelf({ parse: (_ws: unknown, message: unknown) => `parsed ${message}` })
    const reader = connect(port, '/shelf/socket')
    await reader.opened
    reader.send('Dune')
    expect(await reader.until((f) => f.length === 1)).toBe(true)
    expect(reader.json()).toEqual([{ got: 'parsed Dune', type: 'string' }])
    reader.close()
  })
})

describe('WebSocket routes: realtime channels', () => {
  it('forwards channel messages as { event, id, data }, filtered for the user', async () => {
    const { port } = library()
    const ada = connect(port, '/loans/live', { 'x-member': 'ada' })
    const bob = connect(port, '/loans/live', { 'x-member': 'bob' })
    await ada.opened
    await bob.opened
    // published from a message handler, to ada only
    ada.send({ type: 'return', loanId: 'L1' })
    expect(await ada.until((f) => f.some((x) => (x as { event?: string }).event))).toBe(true)
    // published from an HTTP route, to everyone
    await fetch(`http://localhost:${port}/loans/L2/overdue`, {
      method: 'POST',
      headers: { 'x-member': 'staff1' },
    })
    expect(await bob.until((f) => f.some((x) => (x as { event?: string }).event))).toBe(true)
    expect(
      await ada.until((f) => f.filter((x) => (x as { event?: string }).event).length === 2),
    ).toBe(true)
    const adaEvents = ada.json().filter((f) => f.event)
    expect(adaEvents.map((e) => e.data)).toEqual([
      { loanId: 'L1', status: 'returned' },
      { loanId: 'L2', status: 'overdue' },
    ])
    expect(adaEvents[0]).toMatchObject({ event: 'loan-updates', id: expect.any(String) })
    const bobEvents = bob.json().filter((f) => f.event)
    expect(bobEvents.map((e) => e.data.loanId)).toEqual(['L2'])
    ada.close()
    bob.close()
  })
})

describe('WebSocket routes: realtime at scale (ADR-138)', () => {
  it('a message for a user and/or tenant reaches only the sockets it is for', async () => {
    const { port } = library()
    const sockets = {
      adaT1: connect(port, '/loans/live', { 'x-member': 'ada', 'x-tenant': 't1' }),
      adaT2: connect(port, '/loans/live', { 'x-member': 'ada', 'x-tenant': 't2' }),
      bobT1: connect(port, '/loans/live', { 'x-member': 'bob', 'x-tenant': 't1' }),
      bob: connect(port, '/loans/live', { 'x-member': 'bob' }),
    }
    for (const socket of Object.values(sockets)) expect(await socket.opened).toBe(true)
    const send = (loanId: string, to?: { userId?: string; tenantId?: string }) =>
      fetch(`http://localhost:${port}/test/publish`, {
        method: 'POST',
        headers: { 'x-member': 'staff1', 'content-type': 'application/json' },
        body: JSON.stringify({ loanId, to }),
      })
    await send('all')
    await send('ada', { userId: 'ada' })
    await send('t1', { tenantId: 't1' })
    await send('ada-t1', { userId: 'ada', tenantId: 't1' })
    await send('end')
    const seen = async (socket: ReturnType<typeof connect>) => {
      await socket.until((f) =>
        f.some((x) => (x as { data?: { loanId?: string } }).data?.loanId === 'end'),
      )
      return socket
        .json()
        .filter((f) => f.event)
        .map((f) => f.data.loanId)
    }
    expect(await seen(sockets.adaT1)).toEqual(['all', 'ada', 't1', 'ada-t1', 'end'])
    expect(await seen(sockets.adaT2)).toEqual(['all', 'ada', 'end'])
    expect(await seen(sockets.bobT1)).toEqual(['all', 't1', 'end'])
    expect(await seen(sockets.bob)).toEqual(['all', 'end'])
    for (const socket of Object.values(sockets)) socket.close()
  })

  it('inside a tenant a message stays in it, unless `allTenants` (ADR-148)', async () => {
    const { port } = library()
    const sockets = {
      t1: connect(port, '/loans/live', { 'x-member': 'ada', 'x-tenant': 't1' }),
      t2: connect(port, '/loans/live', { 'x-member': 'ada', 'x-tenant': 't2' }),
      none: connect(port, '/loans/live', { 'x-member': 'bob' }),
    }
    for (const socket of Object.values(sockets)) expect(await socket.opened).toBe(true)
    const send = (loanId: string, tenant: string | undefined, to?: { allTenants?: boolean }) =>
      fetch(`http://localhost:${port}/test/publish`, {
        method: 'POST',
        headers: {
          'x-member': 'staff1',
          'content-type': 'application/json',
          ...(tenant && { 'x-tenant': tenant }),
        },
        body: JSON.stringify({ loanId, to }),
      })
    await send('in-t1', 't1')
    await send('every', 't1', { allTenants: true })
    await send('end', undefined)
    const seen = async (socket: ReturnType<typeof connect>) => {
      await socket.until((f) =>
        f.some((x) => (x as { data?: { loanId?: string } }).data?.loanId === 'end'),
      )
      return socket
        .json()
        .filter((f) => f.event)
        .map((f) => f.data.loanId)
    }
    expect(await seen(sockets.t1)).toEqual(['in-t1', 'every', 'end'])
    expect(await seen(sockets.t2)).toEqual(['every', 'end'])
    expect(await seen(sockets.none)).toEqual(['every', 'end'])
    for (const socket of Object.values(sockets)) socket.close()
  })

  it('the sockets of a channel share one subscription to the provider; the last to leave ends it', async () => {
    let subscribed = 0
    let unsubscribed = 0
    const handlers = new Set<(m: unknown) => void>()
    const counting = definePlugin({
      name: 'counting-realtime',
      temenos: '^1',
      provides: Realtime,
      setup: ({ provide }) =>
        provide(Realtime, {
          async publish(message) {
            for (const h of handlers) h(message)
          },
          subscribe(channel, handler) {
            // the channel of the route: an instance also listens once for realtime.disconnect()
            const counted = channel === loanUpdates.name
            if (counted) subscribed++
            handlers.add(handler as never)
            return () => {
              if (counted) unsubscribed++
              handlers.delete(handler as never)
            }
          },
        }),
    })()
    const app = createApp({ logger: { level: 'silent' } })
      .use(memberAuth)
      .use(counting)
      .use(routes('/loans').ws('/live', { channels: [loanUpdates] }))
      .listen(0)
    running.push(app)
    const port = app.server?.port as number
    const many = Array.from({ length: 20 }, (_, i) =>
      connect(port, '/loans/live', { 'x-member': `m${i}` }),
    )
    for (const socket of many) expect(await socket.opened).toBe(true)
    expect(subscribed).toBe(1)
    for (const socket of many) socket.close()
    for (let waited = 0; unsubscribed === 0 && waited < 2000; waited += 10) await Bun.sleep(10)
    expect(unsubscribed).toBe(1)
  })

  it('a socket back with ?lastEventId= is caught up, then moves to the shared topics: nothing twice', async () => {
    const { port } = library()
    const send = (loanId: string) =>
      fetch(`http://localhost:${port}/test/publish`, {
        method: 'POST',
        headers: { 'x-member': 'staff1', 'content-type': 'application/json' },
        body: JSON.stringify({ loanId }),
      })
    const loanIds = (socket: ReturnType<typeof connect>) =>
      socket
        .json()
        .filter((f) => f.event)
        .map((f) => f.data.loanId)
    const first = connect(port, '/loans/live', { 'x-member': 'ada' })
    expect(await first.opened).toBe(true)
    await send('a')
    expect(await first.until((f) => f.some((x) => (x as { event?: string }).event))).toBe(true)
    const seen = first.json().find((f) => f.event)?.id as string
    first.close()
    await send('b')
    await send('c')
    const back = connect(port, `/loans/live?lastEventId=${seen}`, { 'x-member': 'ada' })
    expect(await back.opened).toBe(true)
    await send('d')
    expect(
      await back.until((f) =>
        f.some((x) => (x as { data?: { loanId?: string } }).data?.loanId === 'd'),
      ),
    ).toBe(true)
    await Bun.sleep(50)
    expect(loanIds(back)).toEqual(['b', 'c', 'd'])
    back.close()
  })

  it('a caught-up message whose live copy comes after the history read is sent once (Redis), then topics take over', async () => {
    // like Redis: the history holds a message before the pub/sub connection delivers it
    const handlers = new Map<string, Set<(m: unknown) => void>>()
    const history: { id: string; channel: string; data: unknown }[] = []
    const lateRealtime = definePlugin({
      name: 'late-realtime',
      temenos: '^1',
      provides: Realtime,
      setup: ({ provide }) =>
        provide(Realtime, {
          async publish(message) {
            history.push(message as never)
            setTimeout(() => {
              for (const h of handlers.get(message.channel) ?? []) h(message)
            }, 80)
          },
          subscribe(channel, handler) {
            const set = handlers.get(channel) ?? new Set()
            handlers.set(channel, set)
            set.add(handler as never)
            return () => void set.delete(handler as never)
          },
          recent: (channel) => history.filter((m) => m.channel === channel) as never,
        }),
    })()
    const app = createApp({ logger: { level: 'silent' } })
      .use(memberAuth)
      .use(lateRealtime)
      .use(
        routes('/loans')
          .ws('/live', { channels: [loanUpdates] })
          .post('/:id', async ({ params }) => {
            await realtime.publish(loanUpdates, { loanId: params.id, status: 'due' })
            return { ok: true }
          }),
      )
      .listen(0)
    running.push(app)
    const port = app.server?.port as number
    const send = (id: string) =>
      fetch(`http://localhost:${port}/loans/${id}`, {
        method: 'POST',
        headers: { 'x-member': 'staff1' },
      })
    const loanIds = (socket: ReturnType<typeof connect>) =>
      socket
        .json()
        .filter((f) => f.event)
        .map((f) => f.data.loanId)
    const first = connect(port, '/loans/live', { 'x-member': 'ada' })
    expect(await first.opened).toBe(true)
    await send('a')
    expect(await first.until((f) => f.some((x) => (x as { event?: string }).event))).toBe(true)
    const seen = first.json().find((f) => f.event)?.id as string
    first.close()
    await send('b')
    // back while b is in the history but not yet delivered live
    const back = connect(port, `/loans/live?lastEventId=${seen}`, { 'x-member': 'ada' })
    expect(await back.opened).toBe(true)
    expect(await back.until((f) => f.some((x) => (x as { event?: string }).event))).toBe(true)
    await Bun.sleep(300)
    await send('c')
    expect(
      await back.until((f) =>
        f.some((x) => (x as { data?: { loanId?: string } }).data?.loanId === 'c'),
      ),
    ).toBe(true)
    await Bun.sleep(150)
    expect(loanIds(back)).toEqual(['b', 'c'])
    back.close()
  })

  it('a socket back after more than is kept is told to reload ({ resync: true }); a whole catch-up is not', async () => {
    const { port } = library()
    const old = Bun.randomUUIDv7('hex', Date.now() - 10 * 60_000)
    const late = connect(port, `/loans/live?lastEventId=${old}`, { 'x-member': 'ada' })
    expect(await late.opened).toBe(true)
    expect(await late.until((f) => f.some((x) => (x as { resync?: boolean }).resync))).toBe(true)
    expect(late.json().filter((f) => f.resync)).toHaveLength(1)
    late.close()
    const recent = Bun.randomUUIDv7()
    const soon = connect(port, `/loans/live?lastEventId=${recent}`, { 'x-member': 'ada' })
    expect(await soon.opened).toBe(true)
    expect(await soon.until((f) => f.some((x) => (x as { hello?: string }).hello))).toBe(true)
    await Bun.sleep(50)
    expect(soon.json().some((f) => f.resync)).toBe(false)
    soon.close()
  })

  it('a client that stops reading is cut off, and the app says which one (log + metric)', async () => {
    const big = defineChannel('shelf-scan', t.Object({ pages: t.String() }))
    const app = createApp({ logger: { level: 'silent' } })
      .use(memberAuth)
      .use(routes('/shelves').ws('/live', { channels: [big] }))
      .listen(0)
    running.push(app)
    const port = app.server?.port as number
    const registry = registryOf(app) as { logger: { warn: (...args: unknown[]) => void } }
    const warnings: [string, Record<string, unknown>][] = []
    const warn = registry.logger.warn
    registry.logger.warn = (message: unknown, fields: unknown) => {
      warnings.push([message as string, fields as Record<string, unknown>])
    }
    // a client that upgrades, then never reads again (a frozen tab)
    const stalled = connectNet(port, '127.0.0.1')
    await new Promise<void>((resolve) => {
      stalled.once('connect', () => {
        stalled.write(
          `GET /shelves/live HTTP/1.1\r\nHost: localhost:${port}\r\nx-member: ada\r\n${Object.entries(
            upgradeHeaders,
          )
            .map(([k, v]) => `${k}: ${v}`)
            .join('\r\n')}\r\n\r\n`,
        )
      })
      stalled.once('data', () => {
        stalled.pause()
        resolve()
      })
    })
    const before = renderAppMetrics()
    const counted = (text: string) =>
      Number(
        /temenos_realtime_slow_clients_total\{transport="websocket"\} (\d+)/.exec(text)?.[1] ?? 0,
      )
    // about 1.6 MB a second: past what the network holds, then past 1 MB waiting
    for (let i = 0; i < 300 && !warnings.length; i++) {
      await runWithContext(app, async () => {
        for (let n = 0; n < 10; n++) await realtime.publish(big, { pages: 'x'.repeat(16 * 1024) })
      })
      await Bun.sleep(100)
    }
    registry.logger.warn = warn
    stalled.destroy()
    const [message, fields] = warnings.find(([m]) => m.includes('not reading')) ?? []
    expect(message).toBe('realtime client is not reading; closing its socket')
    expect(fields).toMatchObject({ path: '/shelves/live', userId: 'ada' })
    expect(fields?.waitingBytes as number).toBeGreaterThan(1024 ** 2)
    expect(counted(renderAppMetrics())).toBe(counted(before) + 1)
  }, 30_000)

  it('a socket message over the app bodyLimit closes the socket (1009); slow readers are cut off', async () => {
    const app = createApp({ logger: { level: 'silent' }, bodyLimit: '1kb' })
      .use(routes('/echo', { public: true }).ws('/', { message: (_ws, body) => ({ got: body }) }))
      .listen(0)
    running.push(app)
    const settings = (app as unknown as { config: { websocket: Record<string, unknown> } }).config
      .websocket
    expect(settings).toMatchObject({
      maxPayloadLength: 1024,
      backpressureLimit: 4 * 1024 ** 2,
      closeOnBackpressureLimit: true,
    })
    const port = app.server?.port as number
    const small = connect(port, '/echo')
    expect(await small.opened).toBe(true)
    small.send({ text: 'short' })
    expect(await small.until((f) => f.length === 1)).toBe(true)
    small.send({ text: 'x'.repeat(2000) })
    expect((await small.untilClosed())?.code).toBe(1009)
  })
})

describe('WebSocket routes: shutdown', () => {
  it('closes open sockets (1001) instead of waiting for them', async () => {
    const { app, port } = library()
    const ada = connect(port, '/loans/live', { 'x-member': 'ada' })
    expect(await ada.opened).toBe(true)
    const started = Date.now()
    expect(await shutdown(app, registryOf(app) as never, 5000)).toBe(true)
    expect(Date.now() - started).toBeLessThan(3000)
    expect((await ada.untilClosed())?.code).toBe(1001)
  })
})
