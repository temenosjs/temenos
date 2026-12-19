import type { TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import type { AnyElysia } from 'elysia'
import { type AuthUser, getContext, runWithContext } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { HttpException } from '../errors/http-exception'
import { REASON_PHRASES } from '../errors/http-status'
import { reportError } from '../errors/report'
import { bindLogger } from '../logger'
import type { RealtimeMessage } from '../plugins/contracts'
import { bindRegistry, currentRegistry, type Registry } from '../plugins/registry'
import { type ChannelDefinition, forwardChannel, listenChannel } from '../realtime'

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
 * Bytes a socket may have waiting to be sent before it is cut off: a client that stopped reading
 * (a phone that lost signal, a stalled tab) would otherwise hold every message sent to it in the
 * server's memory, up to Bun's own 16 MB per socket.
 */
export const MAX_SOCKET_BACKLOG = 1024 ** 2

interface Who {
  requestId: string
  user: AuthUser | null
  tenantId: string | null
  registry: Registry | undefined
  /** The Bun server that took the upgrade: it sends channel messages to topics. */
  server: Publisher | undefined
}

interface Socket {
  who: Who
  windowStart: number
  count: number
  closed: boolean
  stops: Array<() => void | Promise<void>>
  close(): void
}

/** What Elysia gives each handler: the Bun socket and the upgrade request's context. */
interface WsLike {
  raw: { getBufferedAmount?(): number; terminate?(): void }
  data: { request: Request }
  send(data: unknown): unknown
  close(code?: number, reason?: string): unknown
}

type Handler = (ws: WsLike, ...rest: unknown[]) => unknown

const sockets = new WeakMap<object, Socket>()
const openSockets = new WeakMap<Registry, Set<Socket>>()

/** A channel message as a socket frame, encoded once for every socket that receives it. */
const frames = new WeakMap<RealtimeMessage, string>()
function frameOf(message: RealtimeMessage): string {
  let text = frames.get(message)
  if (text === undefined) {
    text = JSON.stringify({ event: message.channel, id: message.id, data: message.data })
    frames.set(message, text)
  }
  return text
}

/**
 * The server-wide WebSocket settings Bun reads when the app starts listening: a message larger than
 * the app's `bodyLimit` closes its socket with 1009 instead of being read (Bun's own default is
 * 16 MB), and a socket with more than `MAX_SOCKET_BACKLOG` waiting to be sent is closed rather
 * than queued for (Bun's default is to queue 16 MB, then drop messages without a word). Settings
 * already present are kept.
 */
export function socketLimits(app: AnyElysia, config: { bodyLimit: number }): void {
  const elysia = app as unknown as { config: { websocket?: Record<string, unknown> } }
  elysia.config.websocket ??= {}
  const settings = elysia.config.websocket
  settings.maxPayloadLength ??= config.bodyLimit
  settings.backpressureLimit ??= MAX_SOCKET_BACKLOG
  settings.closeOnBackpressureLimit ??= true
}

/** The part of Bun's server that sends one message to every socket subscribed to a topic. */
interface Publisher {
  publish(topic: string, data: string): number
}

/**
 * Channel messages reach sockets through Bun's topics (ADR-138): each socket subscribes to the
 * topics of what it may see, and each message goes to the one topic of who it is for. Bun then
 * sends it to every socket of that topic in native code, instead of a JavaScript call per socket.
 * A message with `to` goes to the topic with the same user and/or tenant; a socket subscribes to
 * the four combinations of the channel with its own user and tenant.
 */
function topicOf(channel: string, userId: string | undefined, tenantId: string | undefined) {
  return `temenos:realtime:${JSON.stringify([channel, userId ?? null, tenantId ?? null])}`
}

function topicsFor(channel: string, who: Who): string[] {
  const userId =
    who.user?.id === undefined || who.user?.id === null ? undefined : String(who.user.id)
  const tenantId = who.tenantId ?? undefined
  const topics = [topicOf(channel, undefined, undefined)]
  if (userId !== undefined) topics.push(topicOf(channel, userId, undefined))
  if (tenantId !== undefined) topics.push(topicOf(channel, undefined, tenantId))
  if (userId !== undefined && tenantId !== undefined)
    topics.push(topicOf(channel, userId, tenantId))
  return topics
}

interface Forwarder {
  sockets: number
  ready: Promise<() => void | Promise<void>>
}
/** One subscription to the Realtime provider per app, server and channel, shared by its sockets. */
const forwarders = new WeakMap<Publisher, Map<string, Forwarder>>()

function forwarderMap(server: Publisher): Map<string, Forwarder> {
  let map = forwarders.get(server)
  if (!map) {
    map = new Map()
    forwarders.set(server, map)
  }
  return map
}

/** Starts (or joins) the forwarding of a channel's messages to its topics on this server. */
async function joinForwarder(server: Publisher, channel: ChannelDefinition): Promise<void> {
  const map = forwarderMap(server)
  let forwarder = map.get(channel.name)
  if (!forwarder) {
    forwarder = {
      sockets: 0,
      ready: forwardChannel(channel, (message) => {
        server.publish(
          topicOf(message.channel, message.to?.userId, message.to?.tenantId),
          frameOf(message),
        )
      }),
    }
    map.set(channel.name, forwarder)
    forwarder.ready.catch(() => {
      if (map.get(channel.name) === forwarder) map.delete(channel.name)
    })
  }
  forwarder.sockets++
  await forwarder.ready
}

/** Leaves the forwarding of a channel; the last socket to leave ends it. */
async function leaveForwarder(server: Publisher, channel: ChannelDefinition): Promise<void> {
  const map = forwarderMap(server)
  const forwarder = map.get(channel.name)
  if (!forwarder || --forwarder.sockets > 0) return
  map.delete(channel.name)
  const stop = await forwarder.ready.catch(() => undefined)
  await stop?.()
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

/** Runs a handler as work of the app: the user and tenant of the upgrade, the app's logger. */
function runAs<T>(who: Who, fn: () => T | Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: who.requestId, user: who.user, tenantId: who.tenantId },
    async () => {
      const context = getContext()
      if (context && who.registry) {
        bindRegistry(context, who.registry)
        bindLogger(context, who.registry.logger)
        await who.registry.testTransaction?.attach(context)
      }
      return fn()
    },
  )
}

/** Runs a handler as the socket's user; a throw is answered with an `{ error }` frame, reported in the app. */
function handle<T>(ws: WsLike, who: Who, fn: () => T | Promise<T>): Promise<T | undefined> {
  return runAs(who, async () => {
    try {
      return await fn()
    } catch (error) {
      sendJson(ws, errorFrame(who, error))
      return undefined
    }
  })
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
 * The options Temenos gives Elysia for a WebSocket route: every handler runs as the user and tenant
 * the upgrade was checked for (so `currentUser()`, the database, `emit` and `realtime.publish` work
 * as in a request), each message is counted and checked against `body` before the handler sees it,
 * errors go back as `{ error }` frames instead of closing the socket, `channels` forward realtime
 * messages, and shutdown closes open sockets (ADR-126).
 */
function socketOptions(options: Record<string, unknown>): Record<string, unknown> {
  const {
    body,
    channels: channelOption,
    messageLimit,
    open,
    message,
    close,
    upgrade,
    ...rest
  } = options as {
    body?: TSchema
    channels?: unknown
    messageLimit?: unknown
    open?: Handler
    message?: Handler
    close?: Handler
    upgrade?: unknown
  } & Record<string, unknown>
  const limit = limitOf(messageLimit)
  const channels = checkChannels(channelOption)
  const upgrades = new WeakMap<Request, Who>()

  const state = (ws: WsLike): Socket | undefined => sockets.get(ws.raw)

  return {
    ...rest,
    // the hooks of the route (login, role, tenant, rate limit, origin) ran before this, in the
    // upgrade request's context: remember who passed them
    upgrade: async (context: {
      request: Request
      set: { headers: Record<string, unknown> }
      server?: Publisher | null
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
      const socket: Socket = {
        who,
        windowStart: Date.now(),
        count: 0,
        closed: false,
        stops: [],
        close: () => {
          try {
            ws.close(GOING_AWAY, 'server shutting down')
          } catch {}
        },
      }
      sockets.set(ws.raw, socket)
      if (who.registry) {
        const set = openSockets.get(who.registry) ?? new Set<Socket>()
        openSockets.set(who.registry, set)
        set.add(socket)
      }
      // a client that stops reading is cut off once too much waits for it, like a stream (ADR-138)
      const deliver = (message: RealtimeMessage) => {
        if (socket.closed) return
        let sent: unknown
        try {
          sent = ws.send(frameOf(message))
        } catch {
          return
        }
        const waiting = ws.raw.getBufferedAmount?.() ?? 0
        if (sent === 0 || waiting > MAX_SOCKET_BACKLOG) {
          socket.closed = true
          who.registry?.logger.warn('realtime client is not reading; closing its socket', {
            channel: message.channel,
            requestId: who.requestId,
            waitingBytes: waiting,
          })
          // it reads nothing, so a close frame would wait behind the backlog: drop the connection
          try {
            if (ws.raw.terminate) ws.raw.terminate()
            else ws.close(POLICY, 'client is not reading')
          } catch {}
        }
      }
      return handle(ws, who, async () => {
        const server = who.server
        const raw = ws.raw as { subscribe?(topic: string): void }
        for (const channel of channels) {
          if (server && raw.subscribe) {
            for (const topic of topicsFor(channel.name, who)) raw.subscribe(topic)
            const stop = () => leaveForwarder(server, channel)
            socket.stops.push(stop)
            await joinForwarder(server, channel)
          } else {
            // no Bun server to publish through: one subscription per socket
            const stop = await listenChannel(channel, deliver)
            if (socket.closed) await stop()
            else socket.stops.push(stop)
          }
        }
        return open?.(ws)
      })
    },
    message: async (ws: WsLike, data: unknown) => {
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
      if (body && !Value.Check(body, data)) {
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
      return handle(ws, socket.who, () => message?.(ws, data))
    },
    close: async (ws: WsLike, ...args: unknown[]) => {
      const socket = state(ws)
      if (!socket) return undefined
      socket.closed = true
      sockets.delete(ws.raw)
      if (socket.who.registry) openSockets.get(socket.who.registry)?.delete(socket)
      for (const stop of socket.stops.splice(0)) await Promise.resolve(stop()).catch(() => {})
      // the socket is gone: a throw is only reported
      return handle(ws, socket.who, () => close?.(ws, ...args))
    },
  }
}

/** Makes a module's `.ws()` routes Temenos ones. Installed by `routes()`. */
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
