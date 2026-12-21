import type { CacheProvider } from '../plugins/contracts'

/** Options of `memoryCache()`. */
export interface MemoryCacheOptions {
  /** Most entries kept. When full, expired entries go first, then the oldest. Default 10 000. */
  maxEntries?: number
}

interface Entry {
  value: unknown
  /** ms since the epoch, or `null` for no expiry. */
  expires: number | null
}

/**
 * A cache in this process's memory: bounded, with entries that expire. It is what `cache` uses when
 * no cache plugin is installed. Each instance of an app has its own, so it does not share anything
 * between instances (use `@temenosjs/redis` for that).
 */
export function memoryCache(options: MemoryCacheOptions = {}): CacheProvider & { clear(): void } {
  const max = Math.max(1, options.maxEntries ?? 10_000)
  const entries = new Map<string, Entry>()
  let nextSweep = 0

  const live = (key: string): Entry | undefined => {
    const entry = entries.get(key)
    if (!entry) return undefined
    if (entry.expires !== null && entry.expires <= Date.now()) {
      entries.delete(key)
      return undefined
    }
    return entry
  }

  /** Makes room for one more entry: drop the expired, then the oldest. */
  const makeRoom = () => {
    const now = Date.now()
    if (now >= nextSweep || entries.size >= max) {
      nextSweep = now + 60_000
      for (const [k, e] of entries) if (e.expires !== null && e.expires <= now) entries.delete(k)
    }
    while (entries.size >= max) {
      const oldest = entries.keys().next()
      if (oldest.done) break
      entries.delete(oldest.value)
    }
  }

  const put = (key: string, entry: Entry) => {
    // delete first so a rewritten key counts as the newest
    entries.delete(key)
    makeRoom()
    entries.set(key, entry)
  }

  return {
    async get(key) {
      return live(key)?.value
    },
    async set(key, value, opts) {
      put(key, {
        value,
        expires: opts?.ttl === undefined ? null : Date.now() + opts.ttl * 1000,
      })
    },
    async delete(key) {
      entries.delete(key)
    },
    async increment(key, { ttl }) {
      const found = live(key)
      if (found && typeof found.value === 'number') {
        found.value += 1
        return found.value
      }
      put(key, { value: 1, expires: Date.now() + ttl * 1000 })
      return 1
    },
    async count(key) {
      const value = live(key)?.value
      return typeof value === 'number' ? value : 0
    },
    clear: () => entries.clear(),
  }
}
