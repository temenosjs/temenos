import type { RealtimeMessage, RealtimeProvider } from '../plugins/contracts'

/** How many of a channel's latest messages are kept for `Last-Event-ID` replay, and for how long. */
export const RECENT = { count: 100, ms: 5 * 60_000 }

/**
 * Fan-out inside this process: enough for one instance, development and tests. With several
 * instances a message reaches only the streams held by the instance that published it.
 */
export function memoryRealtime(): RealtimeProvider {
  const handlers = new Map<string, Set<(message: RealtimeMessage) => void>>()
  const kept = new Map<string, { message: RealtimeMessage; at: number }[]>()
  return {
    async publish(message) {
      const list = kept.get(message.channel) ?? []
      list.push({ message, at: Date.now() })
      if (list.length > RECENT.count) list.shift()
      kept.set(message.channel, list)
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
    recent(channel) {
      const since = Date.now() - RECENT.ms
      const list = (kept.get(channel) ?? []).filter((entry) => entry.at >= since)
      if (list.length === 0) kept.delete(channel)
      else kept.set(channel, list)
      return list.map((entry) => entry.message)
    },
  }
}
