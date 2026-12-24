import type { RealtimeMessage, RealtimePresence, RealtimeProvider } from '../plugins/contracts'

/** How many of a channel's latest messages are kept for `Last-Event-ID` replay, and for how long. */
export const RECENT = {
  count: 100,
  ms: 5 * 60_000,
  /** The most rooms the in-memory fan-out keeps messages of. */
  rooms: 10_000,
}

/** Who is in each room, inside this process: room -> user -> connection -> expiry time (ms). */
export function memoryPresence(): RealtimePresence {
  const rooms = new Map<string, Map<string, Map<string, number>>>()
  const live = (room: string) => {
    const users = rooms.get(room)
    if (!users) return undefined
    const now = Date.now()
    for (const [user, connections] of users) {
      for (const [connection, until] of connections)
        if (until <= now) connections.delete(connection)
      if (connections.size === 0) users.delete(user)
    }
    if (users.size === 0) rooms.delete(room)
    return rooms.get(room)
  }
  return {
    add(room, userId, connection, ttl) {
      const users = live(room) ?? new Map<string, Map<string, number>>()
      rooms.set(room, users)
      const connections = users.get(userId) ?? new Map<string, number>()
      users.set(userId, connections)
      const fresh = connections.size === 0
      connections.set(connection, Date.now() + ttl * 1000)
      return fresh
    },
    remove(room, userId, connection) {
      const connections = live(room)?.get(userId)
      if (!connections?.delete(connection)) return false
      if (connections.size > 0) return false
      live(room)
      return true
    },
    list(room) {
      return [...(live(room)?.keys() ?? [])].sort()
    },
  }
}

/**
 * Fan-out inside this process: enough for one instance, development and tests. With several
 * instances a message reaches only the streams held by the instance that published it.
 */
export function memoryRealtime(): RealtimeProvider {
  const handlers = new Map<string, Set<(message: RealtimeMessage) => void>>()
  // newest published last, so the rooms quiet for longest are met first
  const kept = new Map<string, { message: RealtimeMessage; at: number }[]>()
  let nextSweep = 0
  let nextTrim = 0
  /**
   * Forgets what can no longer be replayed: a room nobody listens to whose newest message is
   * older than the replay window. Past `RECENT.rooms` the quietest rooms without a listener go too.
   */
  const forget = (now: number) => {
    const since = now - RECENT.ms
    for (const [channel, list] of kept) {
      const newest = list[list.length - 1]
      if (newest && newest.at >= since) break // the rest was published later still
      if (!handlers.has(channel)) kept.delete(channel)
    }
    if (kept.size <= RECENT.rooms) return
    for (const channel of kept.keys()) {
      if (!handlers.has(channel)) kept.delete(channel)
      if (kept.size <= RECENT.rooms) break
    }
  }
  return {
    async publish(message) {
      const now = Date.now()
      const list = kept.get(message.channel) ?? []
      list.push({ message, at: now })
      if (list.length > RECENT.count) list.shift()
      kept.delete(message.channel)
      kept.set(message.channel, list)
      if (now >= nextSweep || (kept.size > RECENT.rooms && now >= nextTrim)) {
        nextSweep = now + 30_000
        forget(now)
        // still over: every room has a listener; do not look again on each message
        nextTrim = kept.size > RECENT.rooms ? now + 1_000 : 0
      }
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
    presence: memoryPresence(),
    /** How many rooms have messages kept: for tests. */
    rooms: () => kept.size,
  } as RealtimeProvider
}
