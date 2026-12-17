import { randomBytes } from 'node:crypto'
import type { AnyElysia } from 'elysia'
import { getAppConfig } from '../app/config'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { BROKER } from '../events/broker'
import { EVENTS } from '../events/engine'
import { Broker, type BrokerMessage } from '../plugins/contracts'
import { SAGAS } from '../sagas/runner'
import { type LocalService, localServices } from '../services/local'
import { assertServiceName } from '../services/names'
import { type MemoryBroker, memoryBroker } from './memory-broker'
import { type Override, type TestApp, testApp } from './test-app'

/** Options of `testSystem()`. */
export interface TestSystemOptions<Apps extends Record<string, AnyElysia>> {
  /** More `[Contract, implementation]` overrides per service, as in `testApp()`. */
  overrides?: { readonly [Name in keyof Apps]?: readonly Override[] }
  /** The broker the services share. Default: a new `memoryBroker()`. */
  broker?: MemoryBroker
  /**
   * Waits of retries and relays in milliseconds instead of seconds (event and message redelivery,
   * outbox relay, saga retries), so a test of an outage ends at once. Restored by `stop()`.
   * Default `true`.
   */
  fastRetries?: boolean
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Shortens the waits of retries and relays for a system test; returns the function that restores them. */
function fastRetries(): () => void {
  const events = EVENTS as Mutable<typeof EVENTS>
  const broker = BROKER as Mutable<typeof BROKER>
  const saved = { events: { ...events }, broker: { ...broker }, sagas: { ...SAGAS } }
  Object.assign(events, {
    relayIntervalMs: 25,
    backoffBaseMs: 10,
    backoffCapMs: 100,
    publishRetryCapMs: 50,
  })
  Object.assign(broker, {
    backoffBaseMs: 5,
    backoffCapMs: 50,
    resubscribeMs: 25,
    pauseCheckMs: 25,
    pausedRetryMs: 10,
  })
  Object.assign(SAGAS, { sweepMs: 25, backoffBaseMs: 5, backoffCapMs: 20 })
  return () => {
    Object.assign(events, saved.events)
    Object.assign(broker, saved.broker)
    Object.assign(SAGAS, saved.sagas)
  }
}

/** Failures to inject into a system under test. Each lasts until `heal()`. */
export interface SystemFaults<Name extends string> {
  /** Calls to the service fail as if it were not running (`503 SERVICE_UNAVAILABLE` after retries). */
  down(service: Name): void
  /** The service answers only after `delay` (`'5s'`): longer than the caller's timeout is a `504`. */
  slow(service: Name, delay: Duration): void
  /** The service answers every call with this error status (default `503`). */
  failing(service: Name, status?: number): void
  /** Ends the faults of one service, or of every service and the broker. */
  heal(service?: Name): void
  /** The broker refuses publishes until `heal()`: the outbox keeps the messages and retries. */
  brokerDown(): void
  /**
   * Delivers every message published so far once more (or those `which` picks), as after a lost
   * acknowledgement. Listeners must not run twice; the inbox drops the copies.
   */
  duplicate(which?: (message: BrokerMessage) => boolean): Promise<void>
  /**
   * Runs `work`, then delivers the messages it published in reverse order, and waits for the
   * system to settle.
   */
  outOfOrder(work: () => Promise<unknown>): Promise<void>
}

/** What `testSystem()` returns: a test app per service, by name, plus the system's controls. */
export type TestSystem<Apps extends Record<string, AnyElysia>> = {
  readonly [Name in keyof Apps]: TestApp<Apps[Name]>
} & {
  /** The broker the services share: `system.broker.published('loans.loan-created.v1')`. */
  readonly broker: MemoryBroker
  /** Failures to inject: services down or slow, the broker down, duplicate or out-of-order delivery. */
  readonly faults: SystemFaults<Extract<keyof Apps, string>>
  /** Starts every service (plugins, listeners, broker subscriptions). */
  ready(): Promise<void>
  /**
   * Waits until nothing is moving: every message delivered, every listener done, including the
   * messages those listeners publish in turn.
   */
  settle(): Promise<void>
  /** Stops every service and takes them off the network of this process. */
  stop(): Promise<void>
}

const RESERVED = new Set(['broker', 'faults', 'ready', 'settle', 'stop'])

interface Fault {
  mode: 'down' | 'slow' | 'failing'
  delayMs?: number
  status?: number
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })

const STATUS_TEXT: Record<number, string> = {
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

/**
 * Runs several services of a system in this process, for tests: each is a `testApp()`, they share
 * an in-memory broker, and every `service('<name>')` client in the process calls the service of that
 * name here, still through its timeout, retries and circuit breaker. Calls carry a real signed
 * service token, so the callee sees the calling service and the acting user.
 *
 * Name each service as its `service()` clients do; the app's `createApp({ service: { name } })`
 * must be the same name. One system per process at a time.
 *
 * @example
 * import { testSystem } from 'temenos/testing'
 *
 * const system = testSystem({ catalog: catalogApp, loans: loansApp, notifications: notificationsApp })
 * await system.ready()
 *
 * await system.loans.as('member-1').loans.post({ bookId: 'b1' })
 * await system.settle()
 * expect(system.notifications.mail.sent).toHaveLength(1)
 *
 * system.faults.down('catalog')
 * expect((await system.loans.as('member-1').loans.post({ bookId: 'b2' })).status).toBe(503)
 */
export function testSystem<const Apps extends Record<string, AnyElysia>>(
  apps: Apps,
  options: TestSystemOptions<Apps> = {},
): TestSystem<Apps> {
  const names = Object.keys(apps) as Array<Extract<keyof Apps, string>>
  if (names.length === 0) {
    throw new TemenosConfigError('testSystem({ ... }): give at least one service, by name.')
  }
  for (const name of names) {
    assertServiceName(name, 'testSystem()')
    if (RESERVED.has(name)) {
      throw new TemenosConfigError(
        `testSystem(): '${name}' is a name the system uses itself (${[...RESERVED].join(', ')}). Give the service another name.`,
      )
    }
    const own = getAppConfig(apps[name] as AnyElysia).service.name
    if (own !== name) {
      throw new TemenosConfigError(
        own === undefined
          ? `testSystem(): the '${name}' app has no service name. Create it with createApp({ service: { name: '${name}' } }).`
          : `testSystem(): the app given as '${name}' is the '${own}' service. Give it as ${own}: ${own}App, as its service() clients name it.`,
      )
    }
    if (localServices.has(name)) {
      throw new TemenosConfigError(
        `testSystem(): a '${name}' service already runs in this process (another system or a fakeService). Stop it first.`,
      )
    }
  }

  // calls between the services carry signed tokens, as in production
  const previousSecret = process.env.SERVICE_SECRET
  if (!previousSecret) process.env.SERVICE_SECRET = randomBytes(32).toString('base64url')

  const restoreTimings = options.fastRetries === false ? () => undefined : fastRetries()
  const broker = options.broker ?? memoryBroker()
  const faults = new Map<string, Fault>()
  const tests = {} as Record<string, TestApp<AnyElysia>>
  const services = new Map<string, LocalService>()

  for (const name of names) {
    const app = apps[name] as AnyElysia
    tests[name] = testApp(app, {
      overrides: [[Broker, broker], ...(options.overrides?.[name] ?? [])],
    })
    const local: LocalService = {
      async handle(request) {
        const fault = faults.get(name)
        if (fault?.mode === 'down') {
          throw new TypeError(`'${name}' is down (testSystem fault)`)
        }
        if (fault?.mode === 'failing') {
          const status = fault.status ?? 503
          return Response.json(
            {
              statusCode: status,
              error: STATUS_TEXT[status] ?? 'Error',
              message: `'${name}' is failing (testSystem fault)`,
              code: 'FAULT_INJECTED',
            },
            { status },
          )
        }
        if (fault?.mode === 'slow') await sleep(fault.delayMs ?? 0)
        return app.handle(request)
      },
    }
    services.set(name, local)
    localServices.set(name, local)
  }

  const settle = async () => {
    for (let round = 0; round < 50; round++) {
      const before = broker.published().length
      await broker.settle()
      await Promise.all(names.map((name) => (tests[name] as TestApp<AnyElysia>).events.flush()))
      await broker.settle()
      if (broker.published().length === before) return
    }
  }

  const controls: SystemFaults<Extract<keyof Apps, string>> = {
    down(service) {
      faults.set(service, { mode: 'down' })
    },
    slow(service, delay) {
      faults.set(service, {
        mode: 'slow',
        delayMs: toMilliseconds(delay, 'system.faults.slow delay'),
      })
    },
    failing(service, status = 503) {
      if (!Number.isInteger(status) || status < 400 || status > 599) {
        throw new TemenosConfigError(
          `system.faults.failing('${service}', ${status}): an error status from 400 to 599.`,
        )
      }
      faults.set(service, { mode: 'failing', status })
    },
    heal(service) {
      if (service !== undefined) {
        faults.delete(service)
        return
      }
      faults.clear()
      broker.up()
    },
    brokerDown() {
      broker.down()
    },
    async duplicate(which) {
      broker.redeliver(which)
      await settle()
    },
    async outOfOrder(work) {
      broker.hold()
      try {
        await work()
        await Promise.all(names.map((name) => (tests[name] as TestApp<AnyElysia>).events.flush()))
      } finally {
        broker.release({ order: 'reverse' })
      }
      await settle()
    },
  }

  return Object.assign(tests, {
    broker,
    faults: controls,
    async ready() {
      for (const name of names) await (tests[name] as TestApp<AnyElysia>).ready()
    },
    settle,
    async stop() {
      for (const [name, local] of services) {
        if (localServices.get(name) === local) localServices.delete(name)
      }
      faults.clear()
      broker.up()
      for (const name of names) await (tests[name] as TestApp<AnyElysia>).stop()
      if (!previousSecret) delete process.env.SERVICE_SECRET
      restoreTimings()
    },
  }) as unknown as TestSystem<Apps>
}
