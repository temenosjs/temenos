import { RedisClient } from 'bun'
import { type Logger, memoryPresence, type RealtimeMessage, type RealtimeProvider } from 'temenos'

/** How many of a channel's latest messages are kept for `Last-Event-ID` replay, and for how long. */
const RECENT = { count: 100, seconds: 300 }

/** Keeps the message in the channel's short history and publishes it, in one step. */
const PUBLISH = `redis.call('RPUSH', KEYS[1], ARGV[2])
redis.call('LTRIM', KEYS[1], -tonumber(ARGV[3]), -1)
redis.call('EXPIRE', KEYS[1], ARGV[4])
return redis.call('PUBLISH', ARGV[1], ARGV[2])`

/** One connection in: `true` when it is the user's first live connection in the room. */
const PRESENCE_ADD = `local now = tonumber(ARGV[1])
local untilMs = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
local first = redis.call('ZCARD', KEYS[2]) == 0
redis.call('ZADD', KEYS[2], untilMs, ARGV[3])
redis.call('PEXPIREAT', KEYS[2], untilMs)
local current = tonumber(redis.call('ZSCORE', KEYS[1], ARGV[4]) or '0')
if untilMs > current then redis.call('ZADD', KEYS[1], untilMs, ARGV[4]) end
if redis.call('PTTL', KEYS[1]) < untilMs - now then redis.call('PEXPIRE', KEYS[1], untilMs - now) end
if first then return 1 end
return 0`

/** One connection out: `true` when the user has no live connection left in the room. */
const PRESENCE_REMOVE = `if redis.call('ZREM', KEYS[2], ARGV[2]) == 0 then return 0 end
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', tonumber(ARGV[1]))
if redis.call('ZCARD', KEYS[2]) > 0 then return 0 end
redis.call('ZREM', KEYS[1], ARGV[3])
return 1`

type Handler = (message: RealtimeMessage) => void
interface Kept {
  message: RealtimeMessage
  at: number
}

export interface RedisRealtime extends RealtimeProvider {
  /** Delivers inside this process only, from now on (Redis was not reachable at start). */
  goLocal(): void
  close(): void
}

/**
 * Realtime over Redis pub/sub: a message published on one instance reaches the streams of every
 * instance. Uses a second connection for subscribing (a subscribed Redis connection can run no
 * other command) and reconnects it on its own. A Redis that fails never fails a request: the
 * message still reaches this instance's streams, and the failure is logged.
 */
export function redisRealtime(options: {
  url: string
  client: RedisClient
  prefix: string
  timeout: number
  logger: Logger
}): RedisRealtime {
  const { client, prefix, logger } = options
  const pubsub = (channel: string) => `${prefix}temenos:realtime:${channel}`
  const history = (channel: string) => `${prefix}temenos:realtime:recent:${channel}`
  /** Users in a room (score: when their last connection expires), and one user's connections. */
  const roomKey = (room: string) => `${prefix}temenos:presence:r:${room}`
  const userKey = (room: string, userId: string) => `${prefix}temenos:presence:c:${room}\n${userId}`
  const localPresence = memoryPresence()

  const handlers = new Map<string, Set<Handler>>()
  /** The id of the last message handed to this instance's streams, per channel (to fill a gap). */
  const lastSeen = new Map<string, string>()
  /** Used when Redis is away for good (`optional` and unreachable at start). */
  const localKept = new Map<string, Kept[]>()
  let local = false
  let stopped = false
  let subscriber: RedisClient | undefined
  let connecting: Promise<void> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let warnedAt = 0

  const warn = (message: string, error: unknown) => {
    // a Redis that is down fails every publish: say so at most every 30 seconds
    if (Date.now() - warnedAt < 30_000) return
    warnedAt = Date.now()
    logger.warn(message, { err: error })
  }

  const deliver = (message: RealtimeMessage) => {
    lastSeen.set(message.channel, message.id)
    for (const handler of [...(handlers.get(message.channel) ?? [])]) {
      try {
        handler(message)
      } catch {
        // one broken stream must not stop the others
      }
    }
  }

  const keepLocally = (message: RealtimeMessage) => {
    const list = localKept.get(message.channel) ?? []
    list.push({ message, at: Date.now() })
    if (list.length > RECENT.count) list.shift()
    localKept.set(message.channel, list)
  }

  const fresh = (list: Kept[]) =>
    list.filter((entry) => entry.at >= Date.now() - RECENT.seconds * 1000).map((e) => e.message)

  const listener = (raw: string) => {
    let kept: Kept
    try {
      kept = JSON.parse(raw) as Kept
    } catch {
      return
    }
    if (kept?.message?.channel) deliver(kept.message)
  }

  const limited = <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`redis: no answer within ${options.timeout} ms`)),
        options.timeout,
      )
    })
    return Promise.race([work, late]).finally(() => clearTimeout(timer))
  }

  async function readRecent(channel: string): Promise<RealtimeMessage[]> {
    const raw = (await limited(client.send('LRANGE', [history(channel), '0', '-1']))) as string[]
    const list: Kept[] = []
    for (const item of raw ?? []) {
      try {
        list.push(JSON.parse(item) as Kept)
      } catch {}
    }
    return fresh(list)
  }

  /** After a reconnect: hand the streams what was published while this instance was away. */
  async function fillGap(channel: string): Promise<void> {
    const last = lastSeen.get(channel)
    if (!last) return
    const kept = await readRecent(channel).catch(() => [])
    const at = kept.findIndex((message) => message.id === last)
    if (at >= 0) for (const message of kept.slice(at + 1)) deliver(message)
  }

  function scheduleReconnect(): void {
    if (stopped || local || retry || handlers.size === 0) return
    const wait = Math.min(250 * 2 ** attempts, 5000)
    attempts++
    retry = setTimeout(() => {
      retry = undefined
      void connect()
    }, wait)
  }

  /** Channels the current subscriber connection listens to. */
  let listening = new Set<string>()

  async function listen(channel: string): Promise<void> {
    const open = subscriber
    if (!open || listening.has(channel)) return
    listening.add(channel)
    try {
      await limited(open.subscribe(pubsub(channel), listener))
    } catch (error) {
      listening.delete(channel)
      warn('redis: could not subscribe to realtime messages', error)
    }
  }

  function connect(): Promise<void> {
    if (subscriber || stopped || local) return Promise.resolve()
    connecting ??= (async () => {
      const next = new RedisClient(options.url, {
        autoReconnect: false,
        connectionTimeout: options.timeout * 5,
      })
      try {
        await limited(next.connect())
      } catch (error) {
        next.close()
        warn('redis: could not open the realtime connection; retrying', error)
        scheduleReconnect()
        return
      } finally {
        connecting = undefined
      }
      if (stopped) {
        next.close()
        return
      }
      next.onclose = (error) => {
        if (subscriber !== next) return
        subscriber = undefined
        if (stopped) return
        warn('redis: the realtime connection closed; reconnecting', error)
        scheduleReconnect()
      }
      const reconnected = attempts > 0
      attempts = 0
      subscriber = next
      listening = new Set()
      for (const channel of [...handlers.keys()]) await listen(channel)
      if (reconnected) for (const channel of [...handlers.keys()]) await fillGap(channel)
    })()
    return connecting
  }

  function close(): void {
    stopped = true
    clearTimeout(retry)
    retry = undefined
    const open = subscriber
    subscriber = undefined
    open?.close()
  }

  return {
    async publish(message) {
      if (local) {
        keepLocally(message)
        deliver(message)
        return
      }
      const json = JSON.stringify({ message, at: Date.now() } satisfies Kept)
      try {
        await limited(
          client.send('EVAL', [
            PUBLISH,
            '1',
            history(message.channel),
            pubsub(message.channel),
            json,
            String(RECENT.count),
            String(RECENT.seconds),
          ]),
        )
      } catch (error) {
        // other instances miss it, this one's streams still get it
        warn('redis: could not publish a realtime message; delivered on this instance only', error)
        deliver(message)
      }
    },

    async subscribe(channel, handler) {
      let set = handlers.get(channel)
      const first = !set
      if (!set) {
        set = new Set()
        handlers.set(channel, set)
      }
      set.add(handler)
      if (first && !local) {
        await connect()
        await listen(channel)
      }
      return async () => {
        const current = handlers.get(channel)
        if (!current?.delete(handler) || current.size > 0) return
        handlers.delete(channel)
        lastSeen.delete(channel)
        if (subscriber && listening.delete(channel)) {
          await subscriber.unsubscribe(pubsub(channel)).catch(() => {})
        }
      }
    },

    async recent(channel) {
      if (local) return fresh(localKept.get(channel) ?? [])
      return readRecent(channel)
    },

    presence: {
      async add(room, userId, connection, ttl) {
        if (local) return localPresence.add(room, userId, connection, ttl)
        const now = Date.now()
        const result = await limited(
          client.send('EVAL', [
            PRESENCE_ADD,
            '2',
            roomKey(room),
            userKey(room, userId),
            String(now),
            String(now + ttl * 1000),
            connection,
            userId,
          ]),
        )
        return Number(result) === 1
      },
      async remove(room, userId, connection) {
        if (local) return localPresence.remove(room, userId, connection)
        const result = await limited(
          client.send('EVAL', [
            PRESENCE_REMOVE,
            '2',
            roomKey(room),
            userKey(room, userId),
            String(Date.now()),
            connection,
            userId,
          ]),
        )
        return Number(result) === 1
      },
      async list(room) {
        if (local) return localPresence.list(room)
        const ids = (await limited(
          client.send('ZRANGE', [roomKey(room), String(Date.now()), '+inf', 'BYSCORE']),
        )) as string[]
        return [...(ids ?? [])].sort()
      },
    },

    goLocal() {
      local = true
      close()
    },

    close,
  }
}
