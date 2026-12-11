import { sharedCounterOf } from '../cache'
import { currentRegistry } from '../plugins/registry'
import type { ReplayStore } from '../webhook'

/** What the `webhook` route option remembers about a request while it is being handled. */
const verified = new WeakMap<
  Request,
  { key: string; release: (key: string) => void | Promise<void> }
>()
/** Why `parse` refused a request, to be thrown by `transform`. */
const rejected = new WeakMap<Request, unknown>()

export const webhookState = {
  /** The app's shared cache as a replay store, or `undefined` to remember in this process only. */
  shared(): ReplayStore | undefined {
    const registry = currentRegistry()
    const counter = registry && sharedCounterOf(registry)
    if (!registry || !counter) return undefined
    return {
      increment: (key, options) =>
        counter.increment(key, options).catch((error) => {
          registry.logger.warn('webhook replay store failed; remembering in memory', { err: error })
          throw error
        }),
      delete: (key) => counter.delete(key),
    }
  },
  verified,
  rejected,
  /** Forget the delivery of a request whose handler failed, so the provider's retry gets through. */
  release(request: Request): void {
    const entry = verified.get(request)
    if (!entry) return
    verified.delete(request) // once only
    void Promise.resolve(entry.release(entry.key)).catch(() => {})
  },
}
