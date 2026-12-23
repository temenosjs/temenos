/**
 * The browser side of a WebSocket route: `connectSocket()` opens the socket, reconnects by itself
 * (asking for what it missed), queues what you send while it is away, and hands each realtime
 * frame to the listener of its event. No dependencies; runs in browsers, Bun, Node 22+ and
 * React Native. Import it from `temenos/client` (ADR-136).
 */
import type { Static, TSchema } from '@sinclair/typebox'

/** A channel as `defineChannel()` makes it: only its name is used here, its schema types the data. */
export interface ClientChannel<Schema extends TSchema = TSchema> {
  readonly name: string
  readonly schema: Schema
}

/** Where the socket is. */
export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

/** A `presence` frame: a user's first connection came online in a room, or their last one left. */
export interface PresenceEvent {
  room: string
  userId: string
  online: boolean
}

/** An `{ error }` frame: the body of the HTTP error a handler threw. */
export interface SocketError {
  statusCode: number
  error: string
  message: string
  code: string
  requestId: string
  details?: unknown
}

export interface ConnectSocketOptions {
  /**
   * Reconnect when the socket drops, waiting `min` milliseconds at first and doubling up to `max`
   * (with jitter). Default `{ min: 500, max: 10_000 }`; `false` never reconnects.
   */
  reconnect?: boolean | { min?: number; max?: number }
  /** WebSocket sub-protocols. */
  protocols?: string | string[]
  /** Messages kept while the socket is away; older ones are dropped first. Default 100. */
  queue?: number
  /** A WebSocket implementation, where there is no global one. */
  WebSocket?: new (
    url: string,
    protocols?: string | string[],
  ) => WebSocket
}

/** What `connectSocket()` returns. `Send` is the shape of what you send (the route's `body`). */
export interface TemenosSocket<Send = unknown> {
  readonly status: SocketStatus
  /** Sends a message (JSON for anything but a string); kept and sent on reconnect while the socket is away. */
  send(message: Send): void
  /** Calls `listener` with the data of each message of this channel. Returns a function that stops it. */
  on<Schema extends TSchema>(
    channel: ClientChannel<Schema>,
    listener: (data: Static<Schema>, id: string) => void,
  ): () => void
  /** Who came online or went offline in a room the socket joined (`presence: true` routes). */
  on(event: 'presence', listener: (data: PresenceEvent, id: string) => void): () => void
  /** Calls `listener` with the data of each realtime frame of this event (a channel name). */
  on<Data = unknown>(event: string, listener: (data: Data, id: string) => void): () => void
  /** Every other frame: what a handler returned or sent with `ws.send`. */
  onMessage<Data = unknown>(listener: (frame: Data) => void): () => void
  /** `{ error }` frames: a refused message (validation, rate limit, an error the handler threw). */
  onError(listener: (error: SocketError) => void): () => void
  /** Calls `listener` whenever the status changes. */
  onStatus(listener: (status: SocketStatus) => void): () => void
  /**
   * Calls `listener` when the socket came back after missing more than the server keeps (over 5
   * minutes away, or more than 100 messages of a channel): the messages it was sent since are not
   * everything, so load the latest state from your API.
   */
  onResync(listener: () => void): () => void
  /** Closes the socket for good. */
  close(): void
}

/** The page's own host for a path such as `/clubs/42/live`, on `ws:` or `wss:`. */
function socketUrl(path: string): URL {
  const base = (globalThis as { location?: { href: string } }).location?.href
  const url = base ? new URL(path, base) : new URL(path)
  if (url.protocol === 'http:') url.protocol = 'ws:'
  else if (url.protocol === 'https:') url.protocol = 'wss:'
  return url
}

/**
 * Opens a WebSocket to a Temenos JS `.ws()` route and keeps it open.
 *
 * @example
 * import { connectSocket } from 'temenos/client'
 * import { clubMessages } from '../server/modules/clubs/club.schema' // or the event name: 'club-message'
 *
 * const socket = connectSocket<{ text: string }>('/clubs/42/live')
 * socket.on(clubMessages, (message) => show(message.from, message.text))
 * socket.on('presence', ({ userId, online }) => mark(userId, online))
 * socket.send({ text: 'hello' })
 */
export function connectSocket<Send = unknown>(
  path: string,
  options: ConnectSocketOptions = {},
): TemenosSocket<Send> {
  const Impl = options.WebSocket ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
  if (!Impl) throw new Error('connectSocket(): there is no WebSocket here; pass options.WebSocket.')
  const retry =
    options.reconnect === false
      ? undefined
      : {
          min: (typeof options.reconnect === 'object' && options.reconnect.min) || 500,
          max: (typeof options.reconnect === 'object' && options.reconnect.max) || 10_000,
        }
  const maxQueued = options.queue ?? 100

  const events = new Map<string, Set<(data: never, id: string) => void>>()
  const messages = new Set<(frame: never) => void>()
  const errors = new Set<(error: SocketError) => void>()
  const statuses = new Set<(status: SocketStatus) => void>()
  const resyncs = new Set<() => void>()
  const queued: string[] = []
  let status: SocketStatus = 'connecting'
  let ws: WebSocket | undefined
  let lastEventId: string | undefined
  let attempts = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const add = <T>(set: Set<T>, listener: T) => {
    set.add(listener)
    return () => void set.delete(listener)
  }
  const setStatus = (next: SocketStatus) => {
    if (status === next) return
    status = next
    for (const listener of [...statuses]) listener(next)
  }
  const emit = <A extends unknown[]>(set: Iterable<(...args: A) => void>, ...args: A) => {
    for (const listener of [...set]) {
      try {
        listener(...args)
      } catch (error) {
        // a broken listener must not stop the socket or the others
        queueMicrotask(() => {
          throw error
        })
      }
    }
  }

  const receive = (raw: unknown) => {
    if (typeof raw !== 'string') return emit(messages as Set<(frame: unknown) => void>, raw)
    let frame: unknown = raw
    try {
      frame = JSON.parse(raw)
    } catch {}
    const f = frame as { event?: unknown; id?: unknown; data?: unknown; error?: unknown } | null
    if (f && typeof f === 'object' && typeof f.event === 'string' && typeof f.id === 'string') {
      lastEventId = f.id
      const listeners = events.get(f.event)
      if (listeners) emit(listeners as Set<(data: unknown, id: string) => void>, f.data, f.id)
      return
    }
    if (f && typeof f === 'object' && (f as { resync?: unknown }).resync === true) {
      return emit(resyncs)
    }
    if (f && typeof f === 'object' && f.error && typeof f.error === 'object' && 'code' in f.error) {
      return emit(errors, f.error as SocketError)
    }
    emit(messages as Set<(frame: unknown) => void>, frame)
  }

  const open = () => {
    if (stopped) return
    const url = socketUrl(path)
    if (lastEventId) url.searchParams.set('lastEventId', lastEventId)
    const socket = new Impl(url.toString(), options.protocols)
    ws = socket
    socket.onopen = () => {
      attempts = 0
      setStatus('open')
      for (const message of queued.splice(0)) socket.send(message)
    }
    socket.onmessage = (event) => receive(event.data)
    socket.onclose = () => {
      if (ws !== socket) return
      ws = undefined
      if (stopped || !retry) {
        stopped = true
        setStatus('closed')
        return
      }
      setStatus('reconnecting')
      const wait = Math.min(retry.min * 2 ** attempts, retry.max)
      attempts++
      timer = setTimeout(open, wait / 2 + Math.random() * (wait / 2))
    }
  }

  open()

  return {
    get status() {
      return status
    },
    send(message) {
      const text = typeof message === 'string' ? message : JSON.stringify(message)
      if (stopped) return
      if (ws && status === 'open') ws.send(text)
      else {
        queued.push(text)
        if (queued.length > maxQueued) queued.shift()
      }
    },
    on(channel: string | ClientChannel, listener: (data: never, id: string) => void) {
      const name = typeof channel === 'string' ? channel : channel.name
      const set = events.get(name) ?? new Set()
      events.set(name, set)
      return add(set, listener)
    },
    onMessage: (listener) => add(messages, listener as (frame: never) => void),
    onError: (listener) => add(errors, listener),
    onStatus: (listener) => add(statuses, listener),
    onResync: (listener) => add(resyncs, listener),
    close() {
      stopped = true
      clearTimeout(timer)
      queued.length = 0
      const socket = ws
      ws = undefined
      socket?.close(1000)
      setStatus('closed')
    },
  } as TemenosSocket<Send>
}
