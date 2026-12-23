import { getContext, isCancelled, type RequestContext } from '../context'
import { type Duration, toSeconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { Cache, type CacheProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, warnPerInstance } from '../plugins/registry'
import { memoryCache } from './memory'

export { type MemoryCacheOptions, memoryCache } from './memory'

/** `{ ttl }` in seconds for a provider, from a `Duration`. */
const ttlOf = (options: { ttl?: Duration } | undefined, what: string) =>
  options?.ttl === undefined ? undefined : { ttl: toSeconds(options.ttl, `cache ${what} ttl`) }

/** A value `cache.wrap` is computing now, and the request it is computed for. */
interface Filling {
  readonly value: Promise<unknown>
  readonly started: number
  readonly context: RequestContext | undefined
}

/** A `compute` running longer than this is not waited for: it may hang. */
const MAX_SHARE_MS = 30_000

const fillingByRegistry = new WeakMap<Registry, Map<string, Filling>>()

function fillingOf(registry: Registry): Map<string, Filling> {
  let filling = fillingByRegistry.get(registry)
  if (!filling) {
    filling = new Map()
    fillingByRegistry.set(registry, filling)
  }
  return filling
}

const memoryByRegistry = new WeakMap<Registry, ReturnType<typeof memoryCache>>()

/** The cache of an app: its `Cache` provider, or a memory cache of its own when it has none. */
export function cacheOf(registry: Registry): CacheProvider {
  const provider = getProvider(registry, Cache)
  if (provider) return provider
  let local = memoryByRegistry.get(registry)
  if (!local) {
    warnPerInstance(registry, 'Cached values and idempotency keys')
    local = memoryCache()
    memoryByRegistry.set(registry, local)
  }
  return local
}

/** The app's `Cache` provider only when a plugin (or a test) installed one that can count. */
export function sharedCounterOf(
  registry: Registry,
):
  | (Required<Pick<CacheProvider, 'increment' | 'delete'>> & Pick<CacheProvider, 'count'>)
  | undefined {
  const provider = getProvider(registry, Cache)
  if (!provider?.increment) return undefined
  return provider as Required<Pick<CacheProvider, 'increment' | 'delete'>> &
    Pick<CacheProvider, 'count'>
}

function registryFor(method: string): Registry {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `cache.${method}() was called outside a request or job, so there is no app to find the Cache provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext(app, fn).`,
    )
  }
  return registry
}

/** A failing cache must not fail the request: log it and carry on as if the cache were empty. */
async function tolerate<T>(
  registry: Registry,
  what: string,
  fallback: T,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    registry.logger.warn(`cache ${what} failed; continuing without the cache`, { err: error })
    return fallback
  }
}

/**
 * Caches JSON values through the installed `Cache` provider (Redis), or in this process's memory
 * when there is none. A cache that fails never fails the call: `get` answers `undefined`, `set` and
 * `delete` do nothing, and `wrap` computes the value (the failure is logged).
 *
 * @example
 * import { cache } from 'temenos'
 *
 * const books = await cache.wrap('catalog', () => listBooks(), { ttl: 60 })
 */
export const cache = {
  /** The value stored under `key`, or `undefined` when there is none (or the cache is down). */
  async get<T = unknown>(key: string): Promise<T | undefined> {
    const registry = registryFor('get')
    return tolerate(registry, `get('${key}')`, undefined, async () => {
      const value = await cacheOf(registry).get(key)
      return value === null ? undefined : (value as T | undefined)
    })
  },
  /**
   * Stores a JSON value. `ttl` is a `Duration` (a number is seconds, or `'10m'`); with none it stays
   * until deleted or evicted.
   */
  async set(key: string, value: unknown, options?: { ttl?: Duration }): Promise<void> {
    const registry = registryFor('set')
    const ttl = ttlOf(options, 'set')
    fillingOf(registry).delete(key)
    await tolerate(registry, `set('${key}')`, undefined, () =>
      cacheOf(registry).set(key, value, ttl),
    )
  },
  async delete(key: string): Promise<void> {
    const registry = registryFor('delete')
    // a value being computed now was read before this: later calls must not get it
    fillingOf(registry).delete(key)
    await tolerate(registry, `delete('${key}')`, undefined, () => cacheOf(registry).delete(key))
  },
  /**
   * Adds one to a counter and returns the new count, atomically. The first call sets the counter's
   * time to live (`ttl`, a `Duration`: seconds or `'1m'`); later calls do not extend it. Unlike the other methods this
   * throws when the cache fails, because a made-up count would be wrong.
   */
  async increment(key: string, options: { ttl: Duration }): Promise<number> {
    const registry = registryFor('increment')
    const provider = cacheOf(registry)
    if (!provider.increment) {
      const owner = registry.providers.get(Cache.name)?.plugin
      throw new TemenosConfigError(
        `The Cache provider '${owner}' does not implement cache.increment(). Use a provider that does, or avoid that method.`,
      )
    }
    const ttl = options?.ttl === undefined ? 0 : toSeconds(options.ttl, 'cache increment ttl')
    if (!(ttl > 0)) {
      throw new TemenosConfigError(
        `cache.increment('${key}'): ttl must be above zero (seconds, or a duration like '1m').`,
      )
    }
    return provider.increment(key, { ttl })
  },
  /**
   * Reads a counter that `increment` keeps, without changing it: `0` when there is none. Like
   * `increment`, this throws when the cache fails.
   */
  async count(key: string): Promise<number> {
    const registry = registryFor('count')
    const provider = cacheOf(registry)
    if (!provider.count) {
      const owner = registry.providers.get(Cache.name)?.plugin
      throw new TemenosConfigError(
        `The Cache provider '${owner}' does not implement cache.count(). Update it (@temenosjs/redis, @temenosjs/memcached), or avoid that method.`,
      )
    }
    return provider.count(key)
  },
  /**
   * The value stored under `key`; when there is none, runs `compute`, stores its result and returns
   * it. Calls that find it missing at the same moment, in one instance of the app, wait for one
   * `compute` and share what it returned, or what it threw. Inside `transaction()` each computes its
   * own, since it holds a connection the other may need. `undefined` results are not stored.
   */
  async wrap<T>(
    key: string,
    compute: () => T | Promise<T>,
    options?: { ttl?: Duration },
  ): Promise<T> {
    const registry = registryFor('wrap')
    const ttl = ttlOf(options, 'wrap')
    const hit = await tolerate(registry, `get('${key}')`, undefined, async () => {
      const value = await cacheOf(registry).get(key)
      return value === null ? undefined : value
    })
    if (hit !== undefined) return hit as T
    const store = (value: T) =>
      tolerate(registry, `set('${key}')`, undefined, () => cacheOf(registry).set(key, value, ttl))
    // an open transaction holds a connection: waiting for one that needs a connection too could
    // empty the pool for good, and what it reads may not be committed yet
    if (getContext()?.tx) {
      const value = await compute()
      if (value !== undefined) await store(value)
      return value
    }
    const filling = fillingOf(registry)
    for (;;) {
      const other = filling.get(key)
      if (!other || isCancelled(other.context) || performance.now() - other.started > MAX_SHARE_MS)
        break
      try {
        const value = (await other.value) as T
        // read back, so it is the same as for a caller that comes a moment later
        const stored = await tolerate(registry, `get('${key}')`, undefined, () =>
          cacheOf(registry).get(key),
        )
        return stored === undefined || stored === null ? value : (stored as T)
      } catch (error) {
        // its request was cut off (408), which is no reason to fail this one
        if (!isCancelled(other.context)) throw error
      }
    }
    const fill = async (): Promise<T> => {
      const value = await compute()
      // deleted or set meanwhile: this value may be older than that
      if (value !== undefined && filling.get(key) === own) await store(value)
      return value
    }
    const own: Filling = { started: performance.now(), context: getContext(), value: fill() }
    filling.set(key, own)
    try {
      return (await own.value) as T
    } finally {
      if (filling.get(key) === own) filling.delete(key)
    }
  },
}
