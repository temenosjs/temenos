import type { TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import type { AnyElysia } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import { isNumericString } from 'elysia/utils'
import { createHandleWSResponse } from 'elysia/ws'
import { type AuthUser, getContext, runWithContext } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { HttpException } from '../errors/http-exception'
import { REASON_PHRASES } from '../errors/http-status'
import { reportError } from '../errors/report'
import { bindLogger } from '../logger'
import { frameworkMetrics, type Gauge } from '../metrics'
import { bindRegistry, currentRegistry, type Registry } from '../plugins/registry'
import {
  type ChannelDefinition,
  closeSocket,
  countSlowClient,
  type NativeSocket,
  openSocket,
  type RealtimeSocket,
  runInSocket,
  TOO_MANY_SOCKETS,
} from '../realtime'

/** The `messageLimit` option of a WebSocket route: how many messages one socket may send. */
export interface MessageLimitOptions {
  max: number
  /** The window: seconds or a duration such as `'10s'`. */
  per: Duration
}

/** Default messages per socket: generous for a chat or a live form, stops a flood. */
const DEFAULT_LIMIT = { max: 100, per: 10_000 }

/** Close codes (RFC 6455 §7.4.1). */
const POLICY = 1008
const GOING_AWAY = 1001

/**
 * Bytes a socket may have waiting to be sent before it is closed (ADR-138): a client that stopped
 * reading (a phone that lost signal, a frozen tab) would otherwise hold every message sent to it in
 * the server's memory, up to Bun's own 16 MB per socket.
 */
export const MAX_SOCKET_BACKLOG = 1024 ** 2

/**
 * Where Bun itself closes a socket (ADR-140). Temenos JS checks every socket each `SLOW_CHECK_MS` and
 * closes one past `MAX_SOCKET_BACKLOG` itself, so it can say which client it was; Bun's own close
 * looks like a dropped network (1006), so it is only the backstop for a client that falls this far
 * behind between two checks.
 */
export const SOCKET_BACKSTOP = 4 * MAX_SOCKET_BACKLOG
/** How often open sockets are checked for clients that stopped reading. */
const SLOW_CHECK_MS = 1000

/**
 * The server-wide WebSocket settings Bun reads when the app starts listening: a message larger than
 * the app's `bodyLimit` closes its socket with 1009 instead of being read (Bun's own default is
 * 16 MB), and a socket with more than `SOCKET_BACKSTOP` waiting to be sent is closed rather than
 * queued for (Bun's default queues 16 MB, then drops messages without a word). Settings already
 * present are kept.
 */
export function socketLimits(app: AnyElysia, config: { bodyLimit: number }): void {
  const elysia = app as unknown as { config: { websocket?: Record<string, unknown> } }
  elysia.config.websocket ??= {}
  const settings = elysia.config.websocket
  settings.maxPayloadLength ??= config.bodyLimit
  settings.backpressureLimit ??= SOCKET_BACKSTOP
  settings.closeOnBackpressureLimit ??= true
}

interface Who {
  requestId: string
  user: AuthUser | null
  tenantId: string | null
  registry: Registry | undefined
  /** The Bun server that took the upgrade: it sends realtime messages by topic. */
  server: NativeSocket['server'] | undefined
}

interface Socket {
  who: Who
  ws: WsLike
  /** The path the socket was opened on, for logs. */
  path: string
  openedAt: number
  /** Bytes waiting to be sent at the last check. */
  waiting: number
  /** Set once the socket was cut off for not reading, so it is reported once. */
  cutOff: boolean
  windowStart: number
  count: number
  closed: boolean
  /** The realtime side (channels, rooms, presence). */
  link: RealtimeSocket
  close(): void
}

/** What Elysia gives each handler: the Bun socket and the upgrade request's context. */
interface WsLike {
  raw: RawSocket
  data: { request: Request }
  /** The message being handled (Elysia's own `ws.body`). */
  body?: unknown
  send(data: unknown): unknown
  close(code?: number, reason?: string): unknown
}

/** The Bun socket under Elysia's wrapper; `data` holds the handlers Elysia's `websocket` calls. */
type RawSocket = object &
  Partial<NativeSocket['raw']> & {
    getBufferedAmount?(): number
    terminate?(): void
    send?(data: unknown): unknown
    data?: { message?: (raw: unknown, message: unknown) => unknown }
  }

type Handler = (ws: WsLike, ...rest: unknown[]) => unknown

const sockets = new WeakMap<object, Socket>()
const openSockets = new WeakMap<Registry, Set<Socket>>()
/** Every open socket of this process, checked for slow clients each `SLOW_CHECK_MS`. */
const watched = new Set<Socket>()
let slowTimer: ReturnType<typeof setInterval> | undefined

let openGauge: Gauge | undefined
const openCount = () =>
  (openGauge ??= frameworkMetrics.gauge('temenos_websockets_open', {
    help: 'WebSockets open on this instance.',
  }))

function watch(socket: Socket): void {
  watched.add(socket)
  openCount().inc()
  if (!slowTimer) {
    slowTimer = setInterval(checkSlowSockets, SLOW_CHECK_MS)
    slowTimer.unref?.()
  }
}

function unwatch(socket: Socket): void {
  if (!watched.delete(socket)) return
  openCount().dec()
  if (watched.size === 0 && slowTimer) {
    clearInterval(slowTimer)
    slowTimer = undefined
  }
}

/** Closes the sockets whose clients stopped reading; remembers how far behind the others are. */
function checkSlowSockets(): void {
  for (const socket of watched) {
    let waiting = 0
    try {
      waiting = socket.ws.raw.getBufferedAmount?.() ?? 0
    } catch {}
    socket.waiting = waiting
    if (waiting > MAX_SOCKET_BACKLOG) cutOff(socket, waiting)
  }
}

/**
 * Says which client was cut off for not reading (a warning, and
 * `temenos_realtime_slow_clients_total`), then drops its connection: it reads nothing, so a close
 * frame would wait behind the backlog. The client sees 1006 and reconnects (ADR-140).
 */
function cutOff(socket: Socket, waiting: number, closedBy: 'temenos' | 'bun' = 'temenos'): void {
  if (socket.cutOff) return
  socket.cutOff = true
  countSlowClient('websocket')
  socket.who.registry?.logger.warn('realtime client is not reading; closing its socket', {
    requestId: socket.who.requestId,
    path: socket.path,
    ...(socket.who.user && { userId: socket.who.user.id }),
    ...(socket.who.tenantId && { tenantId: socket.who.tenantId }),
    waitingBytes: waiting,
    connectedSeconds: Math.round((Date.now() - socket.openedAt) / 1000),
    ...(closedBy === 'bun' && { closedBy: 'backpressure limit' }),
  })
  if (closedBy === 'bun') return
  try {
    if (socket.ws.raw.terminate) socket.ws.raw.terminate()
    else socket.ws.close(POLICY, 'client is not reading')
  } catch {}
}

/** Closes every open WebSocket of the app (1001, going away), so a shutdown does not wait for them. */
export function closeSockets(registry: Registry): void {
  for (const socket of [...(openSockets.get(registry) ?? [])]) socket.close()
}

/** The error a socket is sent: the body of an HTTP error, under `error`. */
function errorFrame(who: Who | undefined, error: unknown) {
  if (error instanceof HttpException) {
    if (error.status >= 500) reportError(error, error.status)
    return {
      error: {
        statusCode: error.status,
        error: REASON_PHRASES[error.status] ?? 'Error',
        message: error.message,
        code: error.code,
        requestId: who?.requestId ?? '',
        ...(error.details !== undefined && { details: error.details }),
      },
    }
  }
  reportError(error, 500)
  return {
    error: {
      statusCode: 500,
      error: REASON_PHRASES[500],
      message: 'Internal server error',
      code: 'INTERNAL_SERVER_ERROR',
      requestId: who?.requestId ?? '',
    },
  }
}

function sendJson(ws: WsLike, value: unknown): void {
  try {
    ws.send(JSON.stringify(value))
  } catch {
    // the socket closed meanwhile
  }
}

/**
 * Sends a realtime frame on the per-socket path, and closes a socket whose client stopped reading
 * once more than `MAX_SOCKET_BACKLOG` waits for it (on the topic path the timed check does it).
 */
function sendFrame(socket: Socket, frame: unknown): void {
  let sent: unknown
  try {
    sent = socket.ws.send(JSON.stringify(frame))
  } catch {
    return
  }
  const waiting = socket.ws.raw.getBufferedAmount?.() ?? 0
  if (sent !== 0 && waiting <= MAX_SOCKET_BACKLOG) return
  cutOff(socket, waiting)
}

const isPromise = (value: unknown): value is Promise<unknown> =>
  typeof (value as Promise<unknown> | null)?.then === 'function'

/**
 * Runs a handler as work of the app: the user and tenant of the upgrade, the app's logger. A
 * handler that does not wait for anything finishes synchronously, without a promise per message
 * (ADR-145); only a test app's transaction makes it wait first.
 */
function runAs<T>(who: Who, fn: () => T, link?: RealtimeSocket): T | Promise<T> {
  return runWithContext(
    { requestId: who.requestId, user: who.user, tenantId: who.tenantId },
    (): T | Promise<T> => {
      const run = link ? () => runInSocket(link, fn) : fn
      const context = getContext()
      if (context && who.registry) {
        bindRegistry(context, who.registry)
        bindLogger(context, who.registry.logger)
        const attached = who.registry.testTransaction?.attach(context)
        if (attached) return attached.then(run)
      }
      return run()
    },
  )
}

/** `runAs` that always answers with a promise: a throw becomes a rejection. */
async function runAsAsync<T>(who: Who, fn: () => T, link?: RealtimeSocket): Promise<Awaited<T>> {
  return await runAs(who, fn, link)
}

/** Runs a handler as the socket's user; a throw is answered with an `{ error }` frame, reported in the app. */
function handle(ws: WsLike, who: Who, fn: () => unknown, link?: RealtimeSocket): unknown {
  const fail = (error: unknown): undefined => {
    sendJson(ws, errorFrame(who, error))
    return undefined
  }
  return runAs(
    who,
    (): unknown => {
      try {
        const result = fn()
        return isPromise(result) ? result.then(undefined, fail) : result
      } catch (error) {
        return fail(error)
      }
    },
    link,
  )
}

/** Elysia's reading of a text frame: JSON when it looks like JSON, a number, a boolean or null. */
function parseFrame(message: unknown): unknown {
  if (typeof message !== 'string') return message
  const start = message.charCodeAt(0)
  if (start === 34 || start === 47 || start === 91 || start === 123) {
    try {
      return JSON.parse(message)
    } catch {
      return message
    }
  }
  if (isNumericString(message)) return +message
  if (message === 'true') return true
  if (message === 'false') return false
  if (message === 'null') return null
  return message
}

/** Elysia's own answer for what a handler returned, for the rare values it treats specially. */
const elysiaReply = createHandleWSResponse(undefined)

/** Sends what a message handler returned, as Elysia does: objects as JSON, `undefined` as nothing. */
function reply(raw: RawSocket, result: unknown): void {
  if (result === undefined) return
  if (
    Buffer.isBuffer(result) ||
    typeof (result as { next?: unknown } | null)?.next === 'function'
  ) {
    elysiaReply(raw as never, result).catch((error: unknown) => reportError(error, 500))
    return
  }
  try {
    raw.send?.(typeof result === 'object' ? JSON.stringify(result) : result)
  } catch {
    // the socket closed meanwhile
  }
}

/**
 * Takes the socket's messages straight from Bun (ADR-145). Elysia's own path builds a new wrapper
 * object (fifteen bound functions) and two promises for every message, about a fifth of the time
 * a message costs; this reads the frame as Elysia does, hands the handler the wrapper made at
 * `open`, and sends the result as Elysia does.
 */
function takeMessages(ws: WsLike, onMessage: (ws: WsLike, data: unknown) => unknown): void {
  const raw = ws.raw
  if (!raw.data || typeof raw.data.message !== 'function' || typeof raw.send !== 'function') return
  const take = (message: unknown) => {
    const data = parseFrame(message)
    ws.body = data
    let result: unknown
    try {
      result = onMessage(ws, data)
    } catch (error) {
      reportError(error, 500)
      return
    }
    if (isPromise(result)) {
      result.then(
        (value) => reply(raw, value),
        (error: unknown) => reportError(error, 500),
      )
    } else reply(raw, result)
  }
  // handled after Bun's callback returns, as Elysia does: the answers to all the frames of one read
  // then leave in one write instead of one system call each
  raw.data.message = (_raw, message) => queueMicrotask(() => take(message))
}

/**
 * A message's `body` check, compiled once per route: the interpreted `Value.Check` walked the schema
 * on every message. A schema the compiler cannot take is still checked the slow way.
 */
function compiledCheck(schema: TSchema): (value: unknown) => boolean {
  try {
    const compiled = TypeCompiler.Compile(schema)
    return (value) => compiled.Check(value)
  } catch {
    return (value) => Value.Check(schema, value)
  }
}

function limitOf(option: unknown): { max: number; per: number } | false {
  if (option === undefined) return DEFAULT_LIMIT
  if (option === false) return false
  const { max, per } = (option ?? {}) as Partial<MessageLimitOptions>
  if (typeof max !== 'number' || !(max >= 1) || per === undefined) {
    throw new TemenosConfigError(
      "A WebSocket route's messageLimit is { max, per } (such as { max: 100, per: '10s' }) or false.",
    )
  }
  return { max, per: toMilliseconds(per, 'messageLimit per') }
}

function checkChannels(option: unknown): readonly ChannelDefinition[] {
  if (option === undefined) return []
  if (
    !Array.isArray(option) ||
    option.some((c) => typeof c?.name !== 'string' || typeof c?.schema !== 'object')
  ) {
    throw new TemenosConfigError(
      "A WebSocket route's channels are a list of defineChannel() results, such as [loanUpdates].",
    )
  }
  return option as readonly ChannelDefinition[]
}

/**
 * The options Temenos JS gives Elysia for a WebSocket route: every handler runs as the user and tenant
 * the upgrade was checked for (so `currentUser()`, the database, `emit` and `realtime.publish` work
 * as in a request), each message is counted and checked against `body` before the handler sees it,
 * errors go back as `{ error }` frames instead of closing the socket, `channels` forward realtime
 * messages, and shutdown closes open sockets (ADR-126).
 */
function socketOptions(options: Record<string, unknown>): Record<string, unknown> {
  const {
    body,
    channels: channelOption,
    presence,
    messageLimit,
    open,
    message,
    close,
    upgrade,
    ...rest
  } = options as {
    body?: TSchema
    channels?: unknown
    presence?: unknown
    messageLimit?: unknown
    open?: Handler
    message?: Handler
    close?: Handler
    upgrade?: unknown
  } & Record<string, unknown>
  const limit = limitOf(messageLimit)
  const channels = checkChannels(channelOption)
  const checkBody = body ? compiledCheck(body) : undefined
  if (presence !== undefined && typeof presence !== 'boolean') {
    throw new TemenosConfigError("A WebSocket route's presence is true or false.")
  }
  const upgrades = new WeakMap<Request, Who>()
  // a route's own `parse` or `response` stays with Elysia, which applies them per message
  const direct = rest.parse === undefined && rest.response === undefined

  const state = (ws: WsLike): Socket | undefined => sockets.get(ws.raw)

  /** Counts a message, checks it against `body`, then runs the route's handler as the socket's user. */
  const onMessage = (ws: WsLike, data: unknown): unknown => {
    const socket = state(ws)
    if (!socket) return undefined
    if (limit) {
      const now = Date.now()
      if (now - socket.windowStart >= limit.per) {
        socket.windowStart = now
        socket.count = 0
      }
      if (++socket.count > limit.max) {
        sendJson(
          ws,
          errorFrame(
            socket.who,
            new HttpException('Too many messages', 429, { code: 'RATE_LIMITED' }),
          ),
        )
        ws.close(POLICY, 'too many messages')
        return undefined
      }
    }
    if (body && checkBody && !checkBody(data)) {
      const details = [...Value.Errors(body, data)].slice(0, 10).map((e) => ({
        field: e.path.replace(/^\//, '').replaceAll('/', '.') || 'message',
        message: e.message,
      }))
      sendJson(
        ws,
        errorFrame(
          socket.who,
          new HttpException('The message is not valid', 400, {
            code: 'VALIDATION_FAILED',
            details,
          }),
        ),
      )
      return undefined
    }
    return handle(ws, socket.who, () => message?.(ws, data), socket.link)
  }

  return {
    ...rest,
    // the hooks of the route (login, role, tenant, rate limit, origin) ran before this, in the
    // upgrade request's context: remember who passed them
    upgrade: async (context: {
      request: Request
      set: { headers: Record<string, unknown> }
      server?: NativeSocket['server'] | null
    }) => {
      const current = getContext()
      upgrades.set(context.request, {
        requestId: current?.requestId ?? crypto.randomUUID(),
        user: current?.user ?? null,
        tenantId: current?.tenantId ?? null,
        registry: currentRegistry(),
        server: typeof context.server?.publish === 'function' ? context.server : undefined,
      })
      if (typeof upgrade === 'function') await upgrade(context)
      else if (upgrade && typeof upgrade === 'object') Object.assign(context.set.headers, upgrade)
    },
    open: async (ws: WsLike) => {
      const who = upgrades.get(ws.data.request)
      if (!who) return
      const url = new URL(ws.data.request.url)
      const lastEventId = url.searchParams.get('lastEventId')?.trim() || undefined
      let resyncSent = false
      const link: RealtimeSocket = {
        id: crypto.randomUUID(),
        channels,
        presence: presence === true,
        lastEventId,
        closed: false,
        request: ws.data.request,
        // the login ended, or realtime.disconnect(): the client connects again with a fresh login
        end: (reason) => {
          try {
            ws.close(POLICY, reason)
          } catch {}
        },
        send: (frame) => sendFrame(socket, frame),
        // the replay may have left messages out: the client reloads (connectSocket's onResync)
        onGap: () => {
          if (resyncSent) return
          resyncSent = true
          sendJson(ws, { resync: true })
        },
      }
      const raw = ws.raw
      if (who.server && raw.subscribe && raw.unsubscribe && raw.publish) {
        link.native = {
          server: who.server,
          raw: raw as NativeSocket['raw'],
        }
      }
      const socket: Socket = {
        who,
        ws,
        path: url.pathname,
        openedAt: Date.now(),
        waiting: 0,
        cutOff: false,
        windowStart: Date.now(),
        count: 0,
        closed: false,
        link,
        close: () => {
          try {
            ws.close(GOING_AWAY, 'server shutting down')
          } catch {}
        },
      }
      sockets.set(ws.raw, socket)
      if (direct) takeMessages(ws, onMessage)
      watch(socket)
      if (who.registry) {
        const set = openSockets.get(who.registry) ?? new Set<Socket>()
        openSockets.set(who.registry, set)
        set.add(socket)
      }
      return handle(
        ws,
        who,
        async () => {
          try {
            await openSocket(link)
          } catch (error) {
            if (!(error instanceof HttpException) || error.code !== TOO_MANY_SOCKETS) throw error
            sendJson(ws, errorFrame(who, error))
            ws.close(POLICY, 'too many connections')
            return undefined
          }
          if (socket.closed) return undefined
          const result = await open?.(ws)
          // the catch-up is for what the socket listens to as it opens; a room joined later
          // starts from its next message
          link.lastEventId = undefined
          // like message(): a value returned from open() is sent (the newcomer's first state)
          if (result !== undefined && !socket.closed) {
            if (typeof result === 'string') ws.send(result)
            else sendJson(ws, result)
          }
          return undefined
        },
        link,
      )
    },
    message: (ws: WsLike, data: unknown) => onMessage(ws, data),
    close: async (ws: WsLike, ...args: unknown[]) => {
      const socket = state(ws)
      if (!socket) return undefined
      socket.closed = true
      socket.link.closed = true
      sockets.delete(ws.raw)
      unwatch(socket)
      // Bun closed it (1006) while it was well behind at the last check: its backpressure limit
      if (args[0] === 1006 && socket.waiting > MAX_SOCKET_BACKLOG / 4) {
        cutOff(socket, socket.waiting, 'bun')
      }
      if (socket.who.registry) openSockets.get(socket.who.registry)?.delete(socket)
      // the socket is gone: a throw is only reported; then it leaves its rooms
      const result = await handle(ws, socket.who, () => close?.(ws, ...args), socket.link)
      await runAsAsync(socket.who, () => closeSocket(socket.link)).catch((error: unknown) =>
        reportError(error, 500),
      )
      return result
    },
  }
}

/** Makes a module's `.ws()` routes Temenos JS ones. Installed by `routes()`. */
export function withSockets<const App extends AnyElysia>(module: App): App {
  const elysiaWs = (module as unknown as { ws: (path: string, options: unknown) => unknown }).ws
  Object.defineProperty(module, 'ws', {
    configurable: true,
    writable: true,
    value(this: App, path: string, options: Record<string, unknown> = {}) {
      return elysiaWs.call(this, path, socketOptions(options))
    },
  })
  return module
}
