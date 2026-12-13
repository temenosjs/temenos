import type { RealtimeMessage, RealtimeProvider } from '../plugins/contracts'

/**
 * Fan-out inside this process: enough for one instance, development and tests. With several
 * instances a message reaches only the streams held by the instance that published it.
 */
export function memoryRealtime(): RealtimeProvider {
  const handlers = new Map<string, Set<(message: RealtimeMessage) => void>>()
  return {
    async publish(message) {
      for (const handler of [...(handlers.get(message.channel) ?? [])]) {
        try {
          handler(message)
        } catch {
          // one broken stream must not stop the others
        }
      }
    },
    subscribe(channel, handler) {
      let set = handlers.get(channel)
      if (!set) {
        set = new Set()
        handlers.set(channel, set)
      }
      set.add(handler)
      return () => {
        set.delete(handler)
        if (set.size === 0) handlers.delete(channel)
      }
    },
  }
}
