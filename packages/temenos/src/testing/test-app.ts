import { treaty } from '@elysiajs/eden'
import type { AnyElysia } from 'elysia'
import { createApp } from '../app/create-app'
import type { AuthUser } from '../context'
import { generateRequestId, runWithContext } from '../context'
import { shutdown } from '../elysia/shutdown'
import { settleEvents } from '../events/engine'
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
  type FakeQueue,
  type FakeSms,
  type FakeStorage,
  fakeCache,
  fakeMail,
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
  /** Stops plugins started by the first request. Call it in `afterAll` when plugins hold resources. */
  stop(): Promise<void>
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
 * Wraps an app for tests: in-memory mail, SMS, storage, cache and queue (read them from the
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
    storage: fakeStorage(),
    cache: fakeCache(),
    queue: fakeQueue(),
  }
  registry.overrides.set(Mail.name, fakes.mail)
  registry.overrides.set(Sms.name, fakes.sms)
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
    async stop() {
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
