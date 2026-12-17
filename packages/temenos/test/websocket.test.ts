import { afterEach, describe, expect, it } from 'bun:test'
import {
  Auth,
  createApp,
  currentTenant,
  currentUser,
  defineChannel,
  definePlugin,
  errors,
  realtime,
  routes,
  t,
  tenantFromHeader,
} from '../src'
import { shutdown } from '../src/elysia/shutdown'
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
