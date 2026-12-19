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
import { bindRegistry, currentRegistry, type Registry } from '../plugins/registry'
import {
  type ChannelDefinition,
  closeSocket,
  openSocket,
  type RealtimeSocket,
  runInSocket,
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

interface Who {
  requestId: string
  user: AuthUser | null
  tenantId: string | null
  registry: Registry | undefined
}

interface Socket {
  who: Who
  windowStart: number
  count: number
  closed: boolean
  /** The realtime side (channels, rooms, presence). */
  link: RealtimeSocket
  close(): void
}

/** What Elysia gives each handler: the Bun socket and the upgrade request's context. */
interface WsLike {
  raw: object
  data: { request: Request }
  send(data: unknown): unknown
  close(code?: number, reason?: string): unknown
}

type Handler = (ws: WsLike, ...rest: unknown[]) => unknown

const sockets = new WeakMap<object, Socket>()
const openSockets = new WeakMap<Registry, Set<Socket>>()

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
function runAs<T>(who: Who, fn: () => T | Promise<T>, link?: RealtimeSocket): Promise<T> {
  return runWithContext(
    { requestId: who.requestId, user: who.user, tenantId: who.tenantId },
    async () => {
      const context = getContext()
      if (context && who.registry) {
        bindRegistry(context, who.registry)
        bindLogger(context, who.registry.logger)
        await who.registry.testTransaction?.attach(context)
      }
      return link ? runInSocket(link, fn) : fn()
    },
  )
}

/** Runs a handler as the socket's user; a throw is answered with an `{ error }` frame, reported in the app. */
function handle<T>(
  ws: WsLike,
  who: Who,
  fn: () => T | Promise<T>,
  link?: RealtimeSocket,
): Promise<T | undefined> {
  return runAs(
    who,
    async () => {
      try {
        return await fn()
      } catch (error) {
        sendJson(ws, errorFrame(who, error))
        return undefined
      }
    },
    link,
  )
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
  if (presence !== undefined && typeof presence !== 'boolean') {
    throw new TemenosConfigError("A WebSocket route's presence is true or false.")
  }
  const upgrades = new WeakMap<Request, Who>()

  const state = (ws: WsLike): Socket | undefined => sockets.get(ws.raw)

  return {
    ...rest,
    // the hooks of the route (login, role, tenant, rate limit, origin) ran before this, in the
    // upgrade request's context: remember who passed them
    upgrade: async (context: { request: Request; set: { headers: Record<string, unknown> } }) => {
      const current = getContext()
      upgrades.set(context.request, {
        requestId: current?.requestId ?? crypto.randomUUID(),
        user: current?.user ?? null,
        tenantId: current?.tenantId ?? null,
        registry: currentRegistry(),
      })
      if (typeof upgrade === 'function') await upgrade(context)
      else if (upgrade && typeof upgrade === 'object') Object.assign(context.set.headers, upgrade)
    },
    open: async (ws: WsLike) => {
      const who = upgrades.get(ws.data.request)
      if (!who) return
      const lastEventId =
        new URL(ws.data.request.url).searchParams.get('lastEventId')?.trim() || undefined
      const link: RealtimeSocket = {
        id: crypto.randomUUID(),
        channels,
        presence: presence === true,
        lastEventId,
        closed: false,
        send: (frame) => sendJson(ws, frame),
      }
      const socket: Socket = {
        who,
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
      if (who.registry) {
        const set = openSockets.get(who.registry) ?? new Set<Socket>()
        openSockets.set(who.registry, set)
        set.add(socket)
      }
      return handle(
        ws,
        who,
        async () => {
          await openSocket(link)
          if (socket.closed) return undefined
          const result = await open?.(ws)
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
      return handle(ws, socket.who, () => message?.(ws, data), socket.link)
    },
    close: async (ws: WsLike, ...args: unknown[]) => {
      const socket = state(ws)
      if (!socket) return undefined
      socket.closed = true
      socket.link.closed = true
      sockets.delete(ws.raw)
      if (socket.who.registry) openSockets.get(socket.who.registry)?.delete(socket)
      // the socket is gone: a throw is only reported; then it leaves its rooms
      const result = await handle(ws, socket.who, () => close?.(ws, ...args), socket.link)
      await runAs(socket.who, () => closeSocket(socket.link)).catch((error: unknown) =>
        reportError(error, 500),
      )
      return result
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
