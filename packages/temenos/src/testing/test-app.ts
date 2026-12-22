import { treaty } from '@elysiajs/eden'
import type { AnyElysia } from 'elysia'
import { createApp } from '../app/create-app'
import type { AuthUser } from '../context'
import { generateRequestId, runWithContext } from '../context'
import { shutdown } from '../elysia/shutdown'
import { settleEvents } from '../events/engine'
import { forgetNotifications } from '../notifications/notify'
import {
  type Ai,
  Auth,
  type AuthProvider,
  type Broker,
  Cache,
  type Contract,
  type Database,
  type ErrorTracker,
  type Flags,
  type ImplementationOf,
  Mail,
  type Payments,
  Push,
  Queue,
  type Realtime,
  type Search,
  Sms,
  Storage,
  type Tracing,
} from '../plugins/contracts'
import { linkRegistry, type Registry, registryOf } from '../plugins/registry'
import {
  type FakeCache,
  type FakeMail,
  type FakePush,
  type FakeQueue,
  type FakeSms,
  type FakeStorage,
  fakeCache,
  fakeMail,
  fakePush,
  fakeQueue,
  fakeSms,
  fakeStorage,
} from './fakes'
import { openRollback } from './rollback'

const USER_HEADER = 'x-temenos-test-user'

type OverrideOf<C> = C extends Contract ? readonly [C, ImplementationOf<C>] : never

/** `[Contract, implementation]` pairs that replace a provider for one test app. */
export type Override = OverrideOf<
  | typeof Ai
  | typeof Mail
  | typeof Sms
  | typeof Push
  | typeof Storage
  | typeof Cache
  | typeof Queue
  | typeof Auth
  | typeof ErrorTracker
  | typeof Database
  | typeof Tracing
  | typeof Search
  | typeof Payments
  | typeof Flags
  | typeof Realtime
  | typeof Broker
>

/** Who a test request is logged in as: a user object, or just an id. */
export type TestUser = string | AuthUser

export interface TestAppOptions {
  /** Replace the provider of a contract, for example `[[Mail, myFakeMail]]`. */
  overrides?: readonly Override[]
  /**
   * `'rollback'` runs the whole test in one transaction on the real database and rolls it back in
   * `stop()`, so tests never see each other's rows and nothing has to be cleaned up. Needs a
   * `Database` provider in the app under test.
   */
  database?: 'rollback'
  /**
   * `'real'` keeps the app's own login (Better Auth, JWT, ...): requests carry a real session cookie
   * or token, and `as(user)` is refused. By default a fake login takes its place, so `as(user)` and
   * `request(path, { user })` log in without one.
   */
  auth?: 'real'
}

export interface TestModuleOptions extends TestAppOptions {
  /** Log `t.client` in as this user. */
  user?: TestUser
}

/** A typed in-process client of the app (Eden). */
export type TestClient<App extends AnyElysia> = ReturnType<typeof treaty<App>>

export interface RawRequestInit extends RequestInit {
  /** Log the request in as this user. */
  user?: TestUser
}

/** What `testApp()` and `testModule()` return. */
export interface TestApp<App extends AnyElysia> {
  /** Typed client with nobody logged in (or the `user` given to `testModule`). */
  readonly client: TestClient<App>
  /** Typed client logged in as this user. A string is the user id. */
  as(user: TestUser): TestClient<App>
  /** A raw request to the app, for things a typed client can not express. */
  request(path: string, init?: RawRequestInit): Promise<Response>
  readonly mail: FakeMail
  readonly sms: FakeSms
  /** Push notifications sent to devices (`notify()`). */
  readonly push: FakePush
  readonly storage: FakeStorage
  readonly cache: FakeCache
  readonly queue: FakeQueue
  readonly events: {
    /**
     * Waits until every event emitted so far has been delivered to its listeners (including events
     * a listener emits in turn). Listeners run after the response, so a test that checks their
     * effect calls this first.
     */
    flush(): Promise<void>
  }
  /**
   * With `database: 'rollback'`, opens the test transaction now and joins the calling code to it,
   * so factories and seeds in the test body are rolled back like the requests are. Without it the
   * transaction opens on the first request and only requests join it. In every case it starts the
   * app's plugins, listeners and jobs now, and waits until its broker subscriptions are open, so a
   * service under test receives messages before its first request.
   */
  ready(): Promise<void>
  /**
   * Serves the app on a real port (default: any free one) for clients that need one, such as a
   * browser or another process. Requests sent there behave like `request()`: with
   * `database: 'rollback'` each runs in a savepoint of the test transaction. Closed by `stop()`.
   */
  serve(port?: number): Promise<{ url: string; port: number }>
  /**
   * Opens a WebSocket to one of the app's `.ws()` routes, logged in as `user` (served on a free
   * port, closed by `stop()`). Resolves once the socket is open; rejects when the route refuses it.
   *
   * @example
   * const ada = await t.socket('/clubs/42/live', { user: 'ada' })
   * ada.send({ text: 'hello' })
   * expect(await ada.next('club-message')).toEqual({ from: 'ada', text: 'hello' })
   */
  socket(path: string, options?: TestSocketOptions): Promise<TestSocket>
  /** Stops plugins started by the first request. Call it in `afterAll` when plugins hold resources. */
  stop(): Promise<void>
}

/** Options of `t.socket()`. */
export interface TestSocketOptions {
  /** Log the socket in as this user. */
  user?: TestUser
  headers?: Record<string, string>
}

/** A WebSocket opened by `t.socket()`. */
export interface TestSocket {
  /** Every frame received so far: JSON parsed, other text as is. */
  readonly frames: unknown[]
  /** Sends a message: JSON for anything but a string. */
  send(message: unknown): void
  /**
   * With `event` (a channel name or `'presence'`), the data of the next realtime frame
   * (`{ event, id, data }`) of that event. Without it, the next other frame: what a handler
   * returned or sent, or an `{ error }` frame. Each frame is taken once. Fails after `timeout`
   * (default 2 seconds) and lists what arrived.
   */
  next(event?: string, options?: { timeout?: number }): Promise<unknown>
  /** Closes the socket and waits until it is closed. */
  close(): Promise<void>
  /** How the socket was closed, once it is: by either side. */
  readonly closed: { code: number; reason: string } | undefined
}

function openTestSocket(url: string, headers: Record<string, string>): Promise<TestSocket> {
  const frames: unknown[] = []
  const taken = new Set<number>()
  let closed: { code: number; reason: string } | undefined
  let wake: (() => void) | undefined
  const ws = new WebSocket(url, { headers } as never)
  ws.onmessage = (e) => {
    const text = String(e.data)
    let value: unknown = text
    try {
      value = JSON.parse(text)
    } catch {}
    frames.push(value)
    wake?.()
  }
  const socket: TestSocket = {
    frames,
    send: (message) => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    async next(event, { timeout = 2000 } = {}) {
      const until = Date.now() + timeout
      for (;;) {
        for (let i = 0; i < frames.length; i++) {
          if (taken.has(i)) continue
          const frame = frames[i] as { event?: unknown; id?: unknown; data?: unknown } | null
          const realtime =
            !!frame &&
            typeof frame === 'object' &&
            typeof frame.event === 'string' &&
            typeof frame.id === 'string'
          if (event === undefined) {
            if (realtime) continue
            taken.add(i)
            return frame
          }
          if (realtime && frame?.event === event) {
            taken.add(i)
            return frame.data
          }
        }
        const left = until - Date.now()
        if (left <= 0 || closed) {
          throw new Error(
            `t.socket(): no ${event === undefined ? 'frame' : `'${event}' frame`} arrived${closed ? ` (closed ${closed.code})` : ` within ${timeout} ms`}. Received: ${JSON.stringify(frames)}`,
          )
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        wake = undefined
      }
    },
    async close() {
      if (closed) return
      const done = new Promise<void>((resolve) => ws.addEventListener('close', () => resolve()))
      ws.close()
      await done
    },
    get closed() {
      return closed
    },
  }
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(socket)
    ws.onerror = () => reject(new Error(`t.socket(): the app refused the WebSocket at ${url}.`))
    ws.onclose = (e) => {
      closed = { code: e.code, reason: e.reason }
      wake?.()
    }
  })
}

/** The app and registry behind each test app, for the other test helpers. */
const behind = new WeakMap<object, { app: AnyElysia; registry: Registry }>()

export function testAppInternals(
  t: TestApp<AnyElysia>,
): { app: AnyElysia; registry: Registry } | undefined {
  return behind.get(t)
}

export function toUser(user: TestUser): AuthUser {
  return typeof user === 'string' ? ({ id: user } as AuthUser) : user
}

function testAuth(): AuthProvider {
  return {
    getSession(request) {
      const raw = request.headers.get(USER_HEADER)
      return raw ? { user: JSON.parse(raw) as AuthUser } : null
    },
  }
}

/**
 * Wraps an app for tests: in-memory mail, SMS, push, storage, cache and queue (read them from the
 * returned object), a typed client, and `as(user)` to log in without a real login.
 *
 * @example
 * const t = testApp(app)
 * const res = await t.as('member-1').loans.post({ bookId })
 * expect(t.sms.sent).toHaveLength(1)
 */
export function testApp<const App extends AnyElysia>(
  app: App,
  options: TestAppOptions & { user?: TestUser } = {},
): TestApp<App> {
  const registry = registryOf(app)
  if (!registry) {
    throw new Error(
      'testApp(app) needs an app made by createApp(). Wrap your routes with createApp().use(routes) or use testModule(routes).',
    )
  }
  // what the app used before this test app: `stop()` puts it back, so the next test file that
  // imports the same app gets its real login and providers whatever order the files run in
  const before = new Map(registry.overrides)
  const fakes = {
    mail: fakeMail(),
    sms: fakeSms(),
    push: fakePush(),
    storage: fakeStorage(),
    cache: fakeCache(),
    queue: fakeQueue(),
  }
  forgetNotifications(registry)
  registry.overrides.set(Mail.name, fakes.mail)
  registry.overrides.set(Sms.name, fakes.sms)
  registry.overrides.set(Push.name, fakes.push)
  registry.overrides.set(Storage.name, fakes.storage)
  registry.overrides.set(Cache.name, fakes.cache)
  registry.overrides.set(Queue.name, fakes.queue)
  const realAuth = options.auth === 'real'
  if (!realAuth) registry.overrides.set(Auth.name, testAuth())
  for (const [contract, implementation] of options.overrides ?? []) {
    registry.overrides.set(contract.name, implementation)
  }
  // opened before the first request; every request of this app joins it until `stop()`
  if (options.database === 'rollback') {
    const rollback = openRollback(registry)
    registry.testTransaction = rollback
    // entered here, in the caller's own scope: `enterWith` inside an async method would not reach it
    rollback.enter()
  }

  // in rollback mode each request runs in a savepoint of its own, ended before the response returns
  const send = (request: Request): Promise<Response> => {
    const open = registry.testTransaction
    return open ? open.send(() => app.handle(request)) : app.handle(request)
  }
  const target = Object.create(app, { handle: { value: send } }) as App

  const refuseFakeLogin = () => {
    throw new Error(
      "testApp(app, { auth: 'real' }) uses the app's own login: sign in through it and send its session cookie or token in the request headers, instead of as(user) or { user }.",
    )
  }
  /** Open servers from `serve()`, closed by `stop()`. */
  const servers: Array<ReturnType<typeof Bun.serve>> = []

  const clientFor = (user?: TestUser): TestClient<App> => {
    if (user && realAuth) refuseFakeLogin()
    return treaty<App>(target, {
      headers: user ? { [USER_HEADER]: JSON.stringify(toUser(user)) } : {},
    }) as TestClient<App>
  }

  /** Set when `socket()` started the app on a port. */
  let listening: { stop(force?: boolean): unknown } | undefined
  const sockets: TestSocket[] = []

  const test: TestApp<App> = {
    client: clientFor(options.user),
    as: (user) => clientFor(user),
    request(path, { user, headers, ...init } = {}) {
      if (user && realAuth) refuseFakeLogin()
      const merged = new Headers(headers)
      if (user) merged.set(USER_HEADER, JSON.stringify(toUser(user)))
      return send(new Request(`http://localhost${path}`, { ...init, headers: merged }))
    },
    ...fakes,
    events: { flush: () => settleEvents(registry) },
    async ready() {
      // A throwaway request starts the plugins, so the Database provider exists. It is run inside
      // a context of its own: the request hook calls `enterWith`, which would otherwise take the
      // store away from the test body for the rest of its scope.
      const start = async () => {
        await runWithContext({ requestId: generateRequestId() }, () =>
          app.handle(new Request('http://localhost/__temenos_ready')),
        )
      }
      if (registry.testTransaction) await registry.testTransaction.ready(start)
      else await start()
      await settleEvents(registry)
    },
    async serve(port = 0) {
      const server = Bun.serve({ port, fetch: (request) => send(request) })
      servers.push(server)
      return { url: `http://localhost:${server.port}`, port: server.port as number }
    },
    async socket(path, { user, headers = {} } = {}) {
      if (user && realAuth) refuseFakeLogin()
      const served = app as unknown as {
        server?: { port?: number } | null
        listen(port: number): unknown
        stop(force?: boolean): unknown
      }
      if (!served.server) {
        served.listen(0)
        listening = served
      }
      const merged: Record<string, string> = { ...headers }
      if (user) merged[USER_HEADER] = JSON.stringify(toUser(user))
      const socket = await openTestSocket(`ws://localhost:${served.server?.port}${path}`, merged)
      sockets.push(socket)
      return socket
    },
    async stop() {
      for (const socket of sockets.splice(0)) await socket.close().catch(() => {})
      if (listening) await Promise.resolve(listening.stop(true)).catch(() => {})
      listening = undefined
      for (const server of servers.splice(0)) await server.stop(true)
      const open = registry.testTransaction
      registry.testTransaction = undefined
      await open?.close()
      await shutdown(app as unknown as AnyElysia, registry)
      registry.overrides.clear()
      for (const [name, implementation] of before) registry.overrides.set(name, implementation)
    },
  }
  behind.set(test, { app, registry })
  linkRegistry(test, registry)
  return test
}

/**
 * Tests one `routes()` module without building the whole app. `user` is who `t.client` is logged
 * in as.
 *
 * @example
 * const t = testModule(loanRoutes, { user: { id: 'u1', role: 'member' } })
 * expect((await t.client.loans.get()).status).toBe(200)
 */
export function testModule<const Module extends AnyElysia>(
  module: Module,
  options: TestModuleOptions = {},
) {
  return testApp(
    createApp().use(module as never) as unknown as AnyElysia,
    options,
  ) as unknown as TestApp<Module>
}
