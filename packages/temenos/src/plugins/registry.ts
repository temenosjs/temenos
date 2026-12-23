import type { AnyElysia } from 'elysia'
import { getContext, type RequestContext, rootContext } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import type { Logger } from '../logger/logger'
import { chainAuthProviders } from './auth-chain'
import type { AuthProvider, Contract, ImplementationOf, PaymentsProvider } from './contracts'
import { combinePayments } from './payments-choice'

/** What the registry keeps about one plugin. */
export interface PluginRecord {
  readonly name: string
  readonly health?: () => unknown
  readonly onStop?: (ctx: never) => unknown
  readonly stopContext?: unknown
}

/** Per-app state of the plugin system. One per `createApp()`; apps never share one. */
export interface Registry {
  app: AnyElysia
  logger: Logger
  readonly providers: Map<string, { plugin: string; implementation: unknown }>
  /** Contracts that take several providers (`Auth`, `Payments`): each plugin's own, in the order they came. */
  readonly providerLists: Map<string, Map<string, unknown>>
  /** Implementations that win over plugin providers (`temenos/testing`). */
  readonly overrides: Map<string, unknown>
  /** Started plugins in start order. */
  readonly started: PluginRecord[]
  readonly pluginNames: Map<string, object>
  /** Plugin starts run one after another, in the order they were asked to start. */
  startQueue: Promise<unknown>
  /** True once shutdown began (a readiness check should answer 503). */
  stopping: boolean
  /**
   * Set by `testApp({ database: 'rollback' })`: a transaction every request of this app joins, and
   * that is rolled back when the test app stops. Never set outside tests.
   */
  testTransaction?:
    | {
        /** Puts the open transaction into the context of a job run or listener. */
        attach(context: RequestContext): Promise<void>
        /** Puts the open transaction into a request's context; inside `send` it gets a savepoint. */
        attachRequest(context: RequestContext): Promise<void>
        /** Sends a request of the test: it runs in a savepoint that ends before this resolves. */
        send<T>(request: () => Promise<T>): Promise<T>
        /** Opens it now, starting the plugins first (`testApp().ready()`). */
        ready(startPlugins: () => Promise<void>): Promise<void>
        /** Enters a context for the test body itself; called from `testApp()`. */
        enter(): RequestContext
        /** Rolls it back and releases the connection. */
        close(): Promise<void>
      }
    | undefined
  shutdown?: Promise<boolean> | undefined
  /**
   * Counts finished shutdowns. Plugins remember the generation they started in, so an app that was
   * stopped (`testApp().stop()`, `app.stop()`) starts its plugins again on its next request or `listen()`.
   */
  generation: number
  /**
   * Run when a stopped app takes its next request or starts listening, so crons, jobs, events, broker
   * subscriptions and sagas start again with it.
   */
  readonly reopen: Array<() => void>
  /** True between a finished shutdown and the app's next start (`stopping` stays true until then). */
  reopening?: boolean
  /** The logs' redaction rules (field names, schema flags, secret values), for what the app stores about itself. */
  redaction?: { hides(field: string): boolean; apply(value: unknown): unknown }
  removeSignals?: (() => void) | undefined
  /** Warnings already logged (see `warnOnce`). */
  warned?: Set<string>
}

/** Starts again what a finished shutdown stopped (see `reopen`); does nothing on a running app. */
export function resume(registry: Registry): void {
  if (!registry.reopening) return
  registry.reopening = false
  registry.stopping = false
  registry.shutdown = undefined
  registry.startQueue = Promise.resolve()
  // plugins compare it with the generation they started in, and start again
  registry.generation++
  for (const step of registry.reopen) step()
}

/** Logs `message` once per app and key. */
export function warnOnce(registry: Registry, key: string, message: string): void {
  registry.warned ??= new Set()
  if (registry.warned.has(key)) return
  registry.warned.add(key)
  registry.logger.warn(message)
}

/**
 * In production, says once that something is kept in this process's memory, so with more than one
 * instance each keeps its own copy. Plugins that share it (Redis) make the warning go away.
 */
export function warnPerInstance(registry: Registry, what: string): void {
  if (process.env.NODE_ENV !== 'production') return
  warnOnce(
    registry,
    `per-instance:${what}`,
    `${what} are kept in this process's memory, so every instance of the app has its own copy: each client gets its full rate limit on every instance, a cache fills once per instance, and a retried request with an idempotency key can run once per instance. Add a shared cache (@temenosjs/redis) before running more than one instance.`,
  )
}

const registries = new WeakMap<object, Registry>()

export function createRegistry(app: AnyElysia, logger: Logger): Registry {
  const registry: Registry = {
    app,
    logger,
    providers: new Map(),
    providerLists: new Map(),
    overrides: new Map(),
    started: [],
    pluginNames: new Map(),
    startQueue: Promise.resolve(),
    stopping: false,
    generation: 0,
    reopen: [],
  }
  registries.set(app, registry)
  return registry
}

/** The registry of an app made by `createApp()`. */
export function registryOf(app: object): Registry | undefined {
  return registries.get(app)
}

/** Objects that stand for an app (a `testApp()`), so `runWithContext(t, fn)` finds the app's registry. */
const standIns = new WeakMap<object, Registry>()

export function linkRegistry(standIn: object, registry: Registry): void {
  standIns.set(standIn, registry)
}

/** The registry of an app, or of the app something stands for. */
export function registryFor(appOrStandIn: object): Registry | undefined {
  return registries.get(appOrStandIn) ?? standIns.get(appOrStandIn)
}

/**
 * The app's registry, kept on the request's own context under a private key (like the logger), so a
 * context made by `withContextOverride` finds the same registry.
 */
const REGISTRY = Symbol('temenos.registry')
type Bound = RequestContext & { [REGISTRY]?: Registry }

/** Ties the current request to its app's registry (like the logger), so services find providers. */
export function bindRegistry(context: RequestContext, registry: Registry): void {
  ;(rootContext(context) as Bound)[REGISTRY] = registry
}

/** The registry of the app that is handling the current request or job. */
export function currentRegistry(): Registry | undefined {
  const context = getContext()
  return context && (rootContext(context) as Bound)[REGISTRY]
}

/**
 * Contracts that take several providers, and how they are made into one. `Auth` (ADR-131): an app
 * signs browsers in with a cookie and scripts with API keys. `Payments` (ADR-156): an app charges
 * some customers through Razorpay and others through Stripe, and each call names which.
 */
const COMBINED: Record<string, (implementations: Map<string, unknown>) => unknown> = {
  Auth: (all) => chainAuthProviders([...all.values()] as AuthProvider[]),
  Payments: (all) => combinePayments(all as Map<string, PaymentsProvider>),
}

/** Registers the implementation of a contract. One provider per contract, except those in `COMBINED`. */
export function provide<C extends Contract>(
  registry: Registry,
  plugin: string,
  contract: C,
  implementation: ImplementationOf<C>,
): void {
  const combine = COMBINED[contract.name]
  if (combine) {
    const list = registry.providerLists.get(contract.name) ?? new Map<string, unknown>()
    registry.providerLists.set(contract.name, list)
    list.set(plugin, implementation) // a plugin that starts again replaces its own
    registry.providers.set(contract.name, {
      plugin: [...list.keys()].join(', '),
      implementation: list.size === 1 ? implementation : combine(list),
    })
    return
  }
  const existing = registry.providers.get(contract.name)
  if (existing && existing.plugin !== plugin) {
    throw new TemenosConfigError(
      `${contract.name} is provided by both '${existing.plugin}' and '${plugin}'. Install only one provider of ${contract.name}.`,
    )
  }
  registry.providers.set(contract.name, { plugin, implementation })
}

/** The provider of a contract for an app, or `undefined` when none is installed. */
export function getProvider<C extends Contract>(
  registry: Registry | undefined,
  contract: C,
): ImplementationOf<C> | undefined {
  if (registry?.overrides.has(contract.name)) {
    return registry.overrides.get(contract.name) as ImplementationOf<C>
  }
  return registry?.providers.get(contract.name)?.implementation as ImplementationOf<C> | undefined
}

/** Runs the stop hooks of started plugins, last started first. A failing hook does not stop the rest. */
export async function stopPlugins(registry: Registry): Promise<void> {
  while (registry.started.length > 0) {
    const record = registry.started.pop() as PluginRecord
    try {
      await record.onStop?.(record.stopContext as never)
    } catch (error) {
      registry.logger.error(`plugin '${record.name}' failed to stop`, { err: error })
    }
  }
}

/** Runs every plugin health check. A check that throws or returns `false` is unhealthy. */
/** How long one plugin's health check may take before `/ready` counts it as failing (ADR-130). */
export const HEALTH_TIMEOUT_MS = 2_000

/**
 * Settles with `work`, or rejects after `ms` with a message naming `what`. Used where a dependency
 * that hangs (a paused database answers nothing) must not hang the caller with it.
 */
export function withinTime<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms)
    timer.unref?.()
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * Runs every started plugin's health check at once, each within `HEALTH_TIMEOUT_MS`: a check that
 * hangs counts as failing, so `/ready` answers 503 quickly instead of hanging with it.
 */
export async function checkHealth(
  registry: Registry,
): Promise<{ plugin: string; ok: boolean; error?: string }[]> {
  const records = registry.started.filter((record) => record.health)
  return Promise.all(
    records.map(async (record) => {
      try {
        const outcome = await withinTime(
          Promise.resolve().then(() => record.health?.()),
          HEALTH_TIMEOUT_MS,
          'the health check',
        )
        return { plugin: record.name, ok: outcome !== false }
      } catch (error) {
        return {
          plugin: record.name,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
  )
}
