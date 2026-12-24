import { AsyncLocalStorage } from 'node:async_hooks'
import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { currentTenant, currentUser, getContext } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { HttpException } from '../errors/http-exception'
import { type Counter, frameworkMetrics } from '../metrics'
import { Auth, Realtime, type RealtimeMessage, type RealtimeProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, warnPerInstance } from '../plugins/registry'
import { TENANT_ID } from '../tenant/validate'
import { memoryRealtime } from './memory'

export { memoryPresence, memoryRealtime } from './memory'

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
/** The event a stream (and the frame a socket) is sent when its replay cannot be whole (ADR-140). */
const RESYNC = 'resync'

/** A realtime channel: a name and the shape of what is sent on it. Make one with `defineChannel()`. */
export interface ChannelDefinition<Schema extends TSchema = TSchema> {
  readonly name: string
  readonly schema: Schema
}

/**
 * Declares a channel that browsers can listen to with Server-Sent Events. Put it in the module's
 * `*.schema.ts`. The name is the SSE event name the browser listens for. Data is JSON: use ISO
 * strings for dates.
 *
 * @example
 * import { defineChannel, t } from 'temenos'
 *
 * export const loanUpdates = defineChannel('loan-updates', t.Object({ loanId: t.String(), status: t.String() }))
 */
export function defineChannel<const Schema extends TSchema>(
  name: string,
  schema: Schema,
): ChannelDefinition<Schema> {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `defineChannel('${name}'): the name must be lower-case words joined by dashes or dots, such as 'loan-updates'.`,
    )
  }
  if (name === RESYNC) {
    throw new TemenosConfigError(
      `defineChannel('${name}'): '${RESYNC}' is the event Temenos JS sends when a reconnecting browser missed more than it keeps. Pick another name, such as 'loan-resync'.`,
    )
  }
  return Object.freeze({ name, schema })
}

/** Options of `realtime.publish`. */
export interface PublishOptions {
  /**
   * Who receives it. `userId` and `tenantId` narrow it to that user's or tenant's streams and
   * sockets; `room` to the sockets that joined the room (`realtime.join`) and the streams opened with
   * that `room`.
   *
   * Sent while a tenant is current (a tenant's request, or a job, listener or `withTenant()` of one)
   * it stays in that tenant unless `tenantId` names another or `allTenants` is `true` (ADR-148).
   * With no current tenant and no `to`, every stream and socket of the channel gets it.
   */
  to?: {
    userId?: string
    tenantId?: string
    room?: string | number
    /**
     * Send past the current tenant on purpose: to every tenant's streams and sockets of the
     * channel (or, with `userId`, to that user's in every tenant). Not with `tenantId` or `room`.
     */
    allTenants?: boolean
  }
  /** Sent from a WebSocket handler: every socket in the room gets it except the one that sent it. */
  skipSender?: boolean
}

/** Options of `realtime.stream`. */
export interface StreamOptions {
  /** Only messages published to this room (`{ to: { room } }`). */
  room?: string | number
  /** Time between keep-alive comments that stop proxies closing a quiet stream (seconds or `'15s'`). Default 15 seconds. */
  heartbeat?: Duration
}

interface Open {
  close(): void
}

const memoryByRegistry = new WeakMap<Registry, RealtimeProvider>()
const openStreams = new WeakMap<Registry, Set<Open>>()

function providerOf(method: string): { registry: Registry; provider: RealtimeProvider } {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `realtime.${method}() was called outside a request or job, so there is no app to find the Realtime provider in. Call it from a route handler, a service called by one, or a job.`,
    )
  }
  const installed = getProvider(registry, Realtime)
  if (installed) return { registry, provider: installed }
  let local = memoryByRegistry.get(registry)
  if (!local) {
    warnPerInstance(registry, 'Realtime messages')
    local = memoryRealtime()
    memoryByRegistry.set(registry, local)
  }
  return { registry, provider: local }
}

let slowClients: Counter<'transport'> | undefined
/** Counts a client cut off for not reading (`temenos_realtime_slow_clients_total`), ADR-140. */
export function countSlowClient(transport: 'websocket' | 'sse'): void {
  slowClients ??= frameworkMetrics.counter('temenos_realtime_slow_clients_total', {
    help: 'Realtime clients (WebSockets, SSE streams) closed because they stopped reading, by transport.',
    labels: ['transport'],
  })
  slowClients.inc({ transport })
}

/** Who a stream or socket belongs to: messages sent with `to` reach only theirs. */
interface Listener {
  userId: string | undefined
  tenantId: string | undefined
}

function listenerNow(): Listener {
  const userId = currentUser()?.id
  return {
    userId: userId === undefined || userId === null ? undefined : String(userId),
    tenantId: currentTenant() ?? undefined,
  }
}

function allowedFor(who: Listener) {
  return (message: RealtimeMessage) => {
    const to = message.to
    if (to?.userId !== undefined && to.userId !== who.userId) return false
    if (to?.tenantId !== undefined && to.tenantId !== who.tenantId) return false
    return true
  }
}

// ---------------------------------------------------------------------------------------------
// Open connections: closed when their login ends, or by `realtime.disconnect()`

/** Why the server closed a connection: the close reason of a socket. */
const LOGIN_EXPIRED = 'login expired'
const LOGGED_OUT = 'logged out'

/** The channel `realtime.disconnect()` reaches every instance on. No `defineChannel` name starts with `$`. */
const CONTROL = '$control'
/** Sockets one user may hold open on one instance: far above any real use, stops one login taking them all. */
const MAX_SOCKETS_PER_USER = 100
/** Rooms one socket may be in at a time. */
const MAX_ROOMS_PER_SOCKET = 100

/** One open socket or stream, as `realtime.disconnect()` and the login's expiry see it. */
interface Connection {
  who: Listener
  /** Closes it: a socket with this close reason, a stream by ending it. */
  end(reason: string): void
  timer?: ReturnType<typeof setTimeout> | undefined
}

interface Connections {
  open: Set<Connection>
  /** Open sockets per user (and tenant). */
  sockets: Map<string, number>
  /** The subscription to `CONTROL`, once made. */
  control?: Promise<unknown> | undefined
}

const connectionsOf = new WeakMap<Registry, Connections>()

function connections(registry: Registry): Connections {
  let found = connectionsOf.get(registry)
  if (!found) {
    found = { open: new Set(), sockets: new Map() }
    connectionsOf.set(registry, found)
  }
  return found
}

const userKey = (who: Listener) => JSON.stringify([who.tenantId ?? null, who.userId])

/** Makes this instance hear `realtime.disconnect()` calls of every instance. A failure is retried by the next connection. */
async function hearDisconnects(registry: Registry, provider: RealtimeProvider): Promise<void> {
  const all = connections(registry)
  all.control ??= Promise.resolve()
    .then(() =>
      provider.subscribe(CONTROL, (message) => {
        // only what was published on the control channel, whatever the provider hands over
        if (message?.channel !== CONTROL) return
        const target = (message.data as { disconnect?: { userId?: unknown; tenantId?: unknown } })
          ?.disconnect
        if (typeof target?.userId !== 'string') return
        for (const connection of [...all.open]) {
          if (connection.who.userId !== target.userId) continue
          if (target.tenantId !== undefined && target.tenantId !== connection.who.tenantId) continue
          connection.end(LOGGED_OUT)
        }
      }),
    )
    .catch((error: unknown) => {
      all.control = undefined
      registry.logger.warn('realtime: could not listen for realtime.disconnect() calls', {
        err: error,
      })
    })
  await all.control
}

/** The longest wait a timer takes (about 24 days). */
const MAX_TIMER = 2 ** 31 - 1

/**
 * When the login behind `request` ends (milliseconds), if the Auth provider says: asked once as a
 * socket or stream opens. Undefined when it does not say, or the user came another way (a service
 * token).
 */
async function loginEnd(
  registry: Registry,
  request: Request,
  who: Listener,
): Promise<number | undefined> {
  if (who.userId === undefined) return undefined
  const auth = getProvider(registry, Auth)
  if (!auth) return undefined
  try {
    const session = await auth.getSession(request)
    if (!session?.user || String(session.user.id) !== who.userId) return undefined
    const at = session.expiresAt
    const time = at instanceof Date ? at.getTime() : at
    return typeof time === 'number' && Number.isFinite(time) ? time : undefined
  } catch {
    return undefined
  }
}

/**
 * Tracks an open connection: `realtime.disconnect()` reaches it, and it ends with its login
 * (`until`). Called once as the connection opens, so a disconnect that arrives while its login is
 * still being read reaches it too, and again with `until` when that is known.
 */
function track(registry: Registry, connection: Connection, until?: number): void {
  connections(registry).open.add(connection)
  if (until === undefined) return
  const wait = () => {
    const left = until - Date.now()
    if (left <= 0) connection.end(LOGIN_EXPIRED)
    else {
      connection.timer = setTimeout(wait, Math.min(left, MAX_TIMER))
      connection.timer.unref?.()
    }
  }
  wait()
}

function untrack(registry: Registry, connection: Connection): void {
  clearTimeout(connection.timer)
  connection.timer = undefined
  connectionsOf.get(registry)?.open.delete(connection)
}

// ---------------------------------------------------------------------------------------------
// Sockets and rooms (ADR-136)

type Stop = () => void | Promise<void>

/** A frame a socket receives for a realtime message. */
export interface SocketFrame {
  event: string
  id: string
  data: unknown
}

/** One open WebSocket of a route with `channels` or `presence`, as the realtime side sees it. */
export interface RealtimeSocket {
  /** Unique per connection. */
  readonly id: string
  readonly channels: readonly ChannelDefinition[]
  readonly presence: boolean
  /**
   * The last message id the browser saw before it reconnected (`?lastEventId=`): later ones are
   * replayed to the channels and rooms the socket listens to while it opens; cleared once `open()`
   * is done, so a room joined later starts from its next message.
   */
  lastEventId: string | undefined
  send(frame: SocketFrame): void
  /** Called when the replay may have left messages out (they were no longer kept): the browser should reload. */
  onGap?(): void
  closed: boolean
  /** The upgrade request: the Auth provider is asked when its login ends. */
  request?: Request
  /** Closes the socket with this reason (its login ended, or `realtime.disconnect()`). */
  end?(reason: string): void
  /** Set when Bun's server can send to the socket by topic (ADR-138): messages then skip `send`. */
  native?: NativeSocket
  /** Filled by `openSocket()`. */
  state?: SocketState
}

/** The parts of Bun's server and socket that send one message to every socket of a topic. */
export interface NativeSocket {
  server: { publish(topic: string, data: string): number }
  raw: {
    subscribe(topic: string): void
    unsubscribe(topic: string): void
    /** To every subscriber of the topic except this socket. */
    publish(topic: string, data: string): number
  }
}

interface SocketState {
  provider: RealtimeProvider
  registry: Registry
  who: Listener
  stops: Stop[]
  /** Scoped room name -> what the socket joined. */
  rooms: Map<string, { room: string; stops: Stop[] }>
  /** Set once the socket is counted and can be closed from the server. */
  connection?: Connection | undefined
}

const socketScope = new AsyncLocalStorage<RealtimeSocket>()
/** Runs `fn` as work of this socket, so `realtime.join()` and `skipSender` know which socket it is. */
export function runInSocket<T>(socket: RealtimeSocket, fn: () => T): T {
  return socketScope.run(socket, fn)
}

const PRESENCE = '$presence'
const PRESENCE_TTL = 60
const PRESENCE_REFRESH = 20_000
const MAX_ROOM = 200

/**
 * Rooms of one tenant never meet another tenant's rooms of the same name, and a room outside any
 * tenant never meets a tenant's: the key always holds the separator, and a tenant id cannot.
 */
function scopedRoom(room: unknown, tenantId: string | undefined, method: string): string {
  const name = typeof room === 'number' ? String(room) : room
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > MAX_ROOM ||
    [...name].some((char) => char.charCodeAt(0) < 32)
  ) {
    throw new TemenosConfigError(
      `realtime.${method}(): a room is a non-empty string (or number) of at most ${MAX_ROOM} characters, such as a club id.`,
    )
  }
  if (tenantId !== undefined && !TENANT_ID.test(tenantId)) {
    throw new TemenosConfigError(
      `realtime.${method}(): the tenant id of a room may only contain letters, digits, _ and -, up to 64 characters.`,
    )
  }
  return `${tenantId ?? ''}/${name}`
}

/** The replay window of the built-in providers (ADR-124): what tells whether a replay is whole. */
const REPLAY = { count: 100, ms: 5 * 60_000 }
/** Instances' clocks differ a little: an id this close to the window's edge counts as outside it. */
const CLOCK_SKEW_MS = 5_000

/** The time in a UUIDv7 message id (milliseconds), or undefined for any other id. */
function idTime(id: string): number | undefined {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return undefined
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
}

/**
 * What a client that last saw `last` missed of one channel's kept messages (`kept` oldest first, or
 * undefined when they could not be read), and whether more may have gone by than is kept: `gap`
 * means the client should load the latest state instead of trusting the replay (ADR-140).
 */
export function missedSince(
  kept: readonly RealtimeMessage[] | undefined,
  last: string,
  now = Date.now(),
): { missed: RealtimeMessage[]; gap: boolean } {
  if (!kept) return { missed: [], gap: true }
  const at = kept.findIndex((message) => message.id === last)
  if (at >= 0) return { missed: kept.slice(at + 1), gap: false }
  const time = idTime(last)
  // not an id Temenos made (or one from before 1.8): nothing to place it by
  if (time === undefined) return { missed: [], gap: true }
  const missed = kept.filter((message) => message.id > last)
  // the kept messages reach back past `last`: nothing between was dropped
  if (missed.length < kept.length) return { missed, gap: false }
  const outside = time < now - REPLAY.ms + CLOCK_SKEW_MS
  return { missed, gap: outside || kept.length >= REPLAY.count }
}

/** A message id that sorts by time, so a socket can be sent everything after the last one it saw. */
function messageId(): string {
  return Bun.randomUUIDv7()
}

/**
 * Hands `key`'s messages that this socket may see to the socket as `event` frames. A socket that
 * reconnected with `lastEventId` is first sent the kept messages newer than that id.
 */
async function deliverTo(
  socket: RealtimeSocket,
  state: SocketState,
  key: string,
  event: string,
): Promise<Stop> {
  if (socket.native) {
    return deliverByTopic(socket as RealtimeSocket & { native: NativeSocket }, state, key, event)
  }
  return (await deliverPerSocket(socket, state, key, event, () => false)).stop
}

/** How long a socket waits for the live copies of messages it was just sent from the history. */
const SETTLE_MS = 1000

/**
 * One subscription to the provider for this socket alone; `done()` true stops its delivery.
 * `settled` resolves once no message sent from the history can still arrive live (with Redis the
 * history read can answer before the pub/sub connection delivers the same message), so the socket
 * can move to the shared topics without getting it twice.
 */
async function deliverPerSocket(
  socket: RealtimeSocket,
  state: SocketState,
  key: string,
  event: string,
  done: () => boolean,
): Promise<{ stop: Stop; settled: Promise<void> }> {
  const allowed = allowedFor(state.who)
  /** Ids sent from the history: their live copy is dropped. */
  const replayed = new Set<string>()
  /** Of those, the recent ones whose live copy may still come. */
  let waiting: Set<string> | undefined
  let settle: () => void = () => {}
  const settled = new Promise<void>((resolve) => {
    settle = resolve
  })
  let replaying: RealtimeMessage[] | undefined = socket.lastEventId ? [] : undefined
  const forward = (message: RealtimeMessage) => {
    if (done() || socket.closed) return
    if (replaying) {
      replaying.push(message)
      return
    }
    if (replayed.delete(message.id)) {
      if (waiting?.delete(message.id) && waiting.size === 0) settle()
      return
    }
    if (!allowed(message) || message.from === socket.id) return
    socket.send({ event, id: message.id, data: message.data })
  }
  const subscribedAt = Date.now()
  const stop = await state.provider.subscribe(key, forward)
  const last = socket.lastEventId
  if (last && state.provider.recent) {
    const kept = await Promise.resolve()
      .then(() => state.provider.recent?.(key) ?? [])
      .catch((error: unknown) => {
        state.registry.logger.warn('realtime: could not read recent messages to replay', {
          channel: event,
          err: error,
        })
        return undefined
      })
    const { missed, gap } = missedSince(kept, last)
    if (gap && !socket.closed) socket.onGap?.()
    for (const message of missed) {
      if (allowed(message) && message.from !== socket.id && !socket.closed) {
        replayed.add(message.id)
        socket.send({ event, id: message.id, data: message.data })
      }
    }
    // a message published before this subscription started was delivered live before it
    waiting = new Set(
      [...replayed].filter((id) => (idTime(id) ?? 0) >= subscribedAt - CLOCK_SKEW_MS),
    )
  }
  const live = replaying ?? []
  replaying = undefined
  for (const message of live) forward(message)
  if (!waiting || waiting.size === 0) settle()
  else setTimeout(settle, SETTLE_MS).unref?.()
  return { stop, settled }
}

// ---------------------------------------------------------------------------------------------
// Fan-out through Bun's topics (ADR-138)
//
// Each key (a channel, a channel in a room, a room's presence) has one subscription to the provider
// per server, shared by its sockets. A message goes to the one topic of who it is for: the key with
// its `to.userId` and/or `to.tenantId`. A socket subscribes to the key's topics it may see: the key
// alone, with its user, with its tenant, and with both. Bun then sends to every socket of the topic
// in native code, instead of a JavaScript call, a filter and a JSON encoding per socket.

type Server = NativeSocket['server']

function topicOf(key: string, userId: string | undefined, tenantId: string | undefined): string {
  return `temenos:realtime:${JSON.stringify([key, userId ?? null, tenantId ?? null])}`
}

function topicsFor(key: string, who: Listener): string[] {
  const topics = [topicOf(key, undefined, undefined)]
  if (who.userId !== undefined) topics.push(topicOf(key, who.userId, undefined))
  if (who.tenantId !== undefined) topics.push(topicOf(key, undefined, who.tenantId))
  if (who.userId !== undefined && who.tenantId !== undefined) {
    topics.push(topicOf(key, who.userId, who.tenantId))
  }
  return topics
}

interface Forwarder {
  sockets: number
  ready: Promise<Stop>
}
const forwarders = new WeakMap<Server, Map<string, Forwarder>>()
/** Sockets of this process by id, so a message sent with `skipSender` leaves out its sender. */
const nativeSockets = new Map<string, NativeSocket['raw']>()

async function joinForwarder(
  server: Server,
  provider: RealtimeProvider,
  key: string,
  event: string,
): Promise<void> {
  let map = forwarders.get(server)
  if (!map) {
    map = new Map()
    forwarders.set(server, map)
  }
  let forwarder = map.get(key)
  if (!forwarder) {
    const forward = (message: RealtimeMessage) => {
      const topic = topicOf(key, message.to?.userId, message.to?.tenantId)
      const text = JSON.stringify({ event, id: message.id, data: message.data })
      // Bun's socket.publish() sends to every subscriber but that socket
      const sender = message.from === undefined ? undefined : nativeSockets.get(message.from)
      try {
        if (sender) sender.publish(topic, text)
        else server.publish(topic, text)
      } catch {
        server.publish(topic, text)
      }
    }
    const created: Forwarder = {
      sockets: 0,
      ready: Promise.resolve().then(() => provider.subscribe(key, forward)),
    }
    forwarder = created
    map.set(key, created)
    created.ready.catch(() => {
      if (map?.get(key) === created) map.delete(key)
    })
  }
  forwarder.sockets++
  try {
    await forwarder.ready
  } catch (error) {
    forwarder.sockets--
    throw error
  }
}

async function leaveForwarder(server: Server, key: string): Promise<void> {
  const map = forwarders.get(server)
  const forwarder = map?.get(key)
  if (!map || !forwarder || --forwarder.sockets > 0) return
  map.delete(key)
  const stop = await forwarder.ready.catch(() => undefined)
  await Promise.resolve(stop?.()).catch(() => {})
}

/**
 * `deliverTo` for a socket Bun can reach by topic. A socket that reconnected with `lastEventId`
 * is caught up first through its own subscription, then moves to the topics in one step once the
 * live copies of what it was sent from the history have passed, so no message falls between the
 * two or comes twice.
 */
async function deliverByTopic(
  socket: RealtimeSocket & { native: NativeSocket },
  state: SocketState,
  key: string,
  event: string,
): Promise<Stop> {
  const { server, raw } = socket.native
  await joinForwarder(server, state.provider, key, event)
  const topics = topicsFor(key, state.who)
  const subscribe = () => {
    if (socket.closed) return
    for (const topic of topics) raw.subscribe(topic)
  }
  if (socket.lastEventId && state.provider.recent) {
    let moved = false
    const own = await deliverPerSocket(socket, state, key, event, () => moved)
    // runs after the provider handed out the message that settled it, to every subscriber
    await own.settled
    moved = true
    subscribe()
    await Promise.resolve(own.stop()).catch(() => {})
  } else {
    subscribe()
  }
  return async () => {
    for (const topic of topics) {
      try {
        raw.unsubscribe(topic)
      } catch {
        // the socket is closed: Bun already took it out of its topics
      }
    }
    await leaveForwarder(server, key)
  }
}

/** Sockets whose presence entries this instance keeps alive. */
const presenceSockets = new Set<RealtimeSocket>()
let presenceTimer: ReturnType<typeof setInterval> | undefined

function refreshPresence(): void {
  for (const socket of presenceSockets) {
    const state = socket.state
    const userId = state?.who.userId
    if (!state || !userId || socket.closed) continue
    for (const scoped of state.rooms.keys()) {
      Promise.resolve()
        .then(() => state.provider.presence?.add(scoped, userId, socket.id, PRESENCE_TTL))
        .catch((error: unknown) =>
          state.registry.logger.warn('realtime: could not refresh presence', { err: error }),
        )
    }
  }
}

function watchPresence(socket: RealtimeSocket, on: boolean): void {
  if (on) presenceSockets.add(socket)
  else presenceSockets.delete(socket)
  if (presenceSockets.size > 0 && !presenceTimer) {
    presenceTimer = setInterval(refreshPresence, PRESENCE_REFRESH)
    presenceTimer.unref?.()
  } else if (presenceSockets.size === 0 && presenceTimer) {
    clearInterval(presenceTimer)
    presenceTimer = undefined
  }
}

async function announce(
  state: SocketState,
  scoped: string,
  data: { room: string; userId: string; online: boolean },
): Promise<void> {
  await state.provider.publish({ id: messageId(), channel: `${PRESENCE}@${scoped}`, data })
}

/** The `code` of the error a socket gets when its user has too many open (the socket is then closed). */
export const TOO_MANY_SOCKETS = 'TOO_MANY_CONNECTIONS'

/**
 * Starts a socket's realtime side: it hears its `channels` (filtered by its user and tenant like a
 * stream). Called by WebSocket routes as the socket opens, in the upgrade's context.
 */
export async function openSocket(socket: RealtimeSocket): Promise<void> {
  const { registry, provider } = providerOf('join')
  if (socket.presence && !provider.presence) {
    throw new TemenosConfigError(
      'A WebSocket route has presence: true, but the Realtime plugin keeps no presence. Use @temenosjs/redis, or a provider with `presence`.',
    )
  }
  const state: SocketState = { provider, registry, who: listenerNow(), stops: [], rooms: new Map() }
  if (state.who.userId !== undefined) {
    const counts = connections(registry).sockets
    const key = userKey(state.who)
    const open = counts.get(key) ?? 0
    if (open >= MAX_SOCKETS_PER_USER) {
      throw new HttpException(
        `This user has ${MAX_SOCKETS_PER_USER} connections open already: close one before opening another.`,
        429,
        { code: TOO_MANY_SOCKETS },
      )
    }
    counts.set(key, open + 1)
  }
  socket.state = state
  const connection: Connection = { who: state.who, end: (reason) => socket.end?.(reason) }
  state.connection = connection
  await hearDisconnects(registry, provider)
  track(registry, connection)
  const until = socket.request ? await loginEnd(registry, socket.request, state.who) : undefined
  // closed meanwhile: closeSocket() has already taken it out, and must not find it tracked again
  if (socket.closed || state.connection !== connection) return
  track(registry, connection, until)
  if (socket.native) nativeSockets.set(socket.id, socket.native.raw)
  for (const channel of socket.channels) {
    const stop = await deliverTo(socket, state, channel.name, channel.name)
    if (socket.closed) await stop()
    else state.stops.push(stop)
  }
}

/** Ends a socket's realtime side: leaves its rooms (others hear it went offline) and stops listening. */
export async function closeSocket(socket: RealtimeSocket): Promise<void> {
  socket.closed = true
  nativeSockets.delete(socket.id)
  const state = socket.state
  if (!state) return
  if (state.connection) {
    untrack(state.registry, state.connection)
    state.connection = undefined
    const counts = connections(state.registry).sockets
    const key = userKey(state.who)
    const open = (counts.get(key) ?? 1) - 1
    if (open > 0) counts.set(key, open)
    else counts.delete(key)
  }
  for (const scoped of [...state.rooms.keys()]) await leaveScoped(socket, state, scoped)
  for (const stop of state.stops.splice(0)) await Promise.resolve(stop()).catch(() => {})
  watchPresence(socket, false)
}

function currentSocket(method: string): RealtimeSocket & { state: SocketState } {
  const socket = socketScope.getStore()
  if (!socket?.state) {
    throw new TemenosConfigError(
      `realtime.${method}() was called outside a WebSocket handler. Call it from open() or message() of a .ws() route with channels or presence.`,
    )
  }
  return socket as RealtimeSocket & { state: SocketState }
}

async function leaveScoped(
  socket: RealtimeSocket,
  state: SocketState,
  scoped: string,
): Promise<void> {
  const joined = state.rooms.get(scoped)
  if (!joined) return
  state.rooms.delete(scoped)
  for (const stop of joined.stops.splice(0)) await Promise.resolve(stop()).catch(() => {})
  const userId = state.who.userId
  if (socket.presence && userId && state.provider.presence) {
    try {
      const last = await state.provider.presence.remove(scoped, userId, socket.id)
      if (last) await announce(state, scoped, { room: joined.room, userId, online: false })
    } catch (error) {
      state.registry.logger.warn('realtime: could not update presence', { err: error })
    }
  }
}

/** Ends every open stream of the app, so a shutdown does not wait for browsers to leave. */
export function closeStreams(registry: Registry): void {
  for (const stream of [...(openStreams.get(registry) ?? [])]) stream.close()
}

const encoder = new TextEncoder()
/** A client that has not read this many queued messages is cut off, so a stalled one cannot grow memory. */
const MAX_QUEUED = 256

function frame(message: RealtimeMessage): string {
  const event = message.channel.split('@')[0]
  return `id: ${message.id}\nevent: ${event}\ndata: ${JSON.stringify(message.data)}\n\n`
}

/**
 * Sends to browsers listening on a channel (Server-Sent Events). The browser opens a route that
 * returns `realtime.stream(channel, request)` and listens with `EventSource`. A message is fire and
 * forget: a browser that is not connected misses it, so keep the truth in your database and use
 * this to say "something changed". A browser that reconnects within a few minutes gets the messages
 * it missed (the last 100 of the channel, through `Last-Event-ID`); after a longer gap it does not.
 *
 * With no Realtime plugin messages are delivered inside this process, which is right for one
 * instance only.
 *
 * @example
 * import { realtime } from 'temenos'
 *
 * // a route the browser connects to (logged in like any other route)
 * routes('/loans').get('/updates', ({ request }) => realtime.stream(loanUpdates, request))
 *
 * // anywhere in a request, job or listener
 * await realtime.publish(loanUpdates, { loanId, status: 'returned' }, { to: { userId: member.id } })
 */
export const realtime = {
  /** Sends `data` (checked against the channel's schema) to the streams of the channel. */
  async publish<const Schema extends TSchema>(
    channel: ChannelDefinition<Schema>,
    data: Static<Schema>,
    options: PublishOptions = {},
  ): Promise<void> {
    const { provider } = providerOf('publish')
    // what a browser would receive: plain JSON
    const json: unknown = JSON.parse(JSON.stringify(data ?? null))
    if (!Value.Check(channel.schema, json)) {
      const first = [...Value.Errors(channel.schema, json)][0]
      throw new TemenosConfigError(
        `realtime.publish(${channel.name}): the data does not match the channel's schema (${first?.path.replace(/^\//, '') || 'data'}: ${first?.message ?? 'invalid'}). Channel data is JSON, so dates must be ISO strings.`,
      )
    }
    const to = options.to
    const allTenants = to?.allTenants === true
    if (allTenants && (to?.tenantId !== undefined || to?.room !== undefined)) {
      throw new TemenosConfigError(
        `realtime.publish(${channel.name}): \`allTenants\` sends to every tenant, so it cannot go with \`${to?.tenantId !== undefined ? 'tenantId' : 'room'}\`${to?.room !== undefined ? ' (a room belongs to one tenant)' : ''}.`,
      )
    }
    // inside a tenant, a publish stays in it unless another tenant or all of them are named (ADR-148)
    const tenantId =
      to?.tenantId !== undefined
        ? String(to.tenantId)
        : allTenants
          ? undefined
          : (currentTenant() ?? undefined)
    const userId = to?.userId === undefined ? undefined : String(to.userId)
    const key =
      to?.room === undefined
        ? channel.name
        : `${channel.name}@${scopedRoom(to.room, tenantId, 'publish')}`
    const sender = options.skipSender ? socketScope.getStore()?.id : undefined
    // a room's key already holds its tenant: its sockets all belong to it
    const target = {
      ...(userId !== undefined && { userId }),
      ...(tenantId !== undefined && to?.room === undefined && { tenantId }),
    }
    await provider.publish({
      id: messageId(),
      channel: key,
      data: json,
      ...(Object.keys(target).length > 0 && { to: target }),
      ...(sender && { from: sender }),
    })
  },

  /**
   * Joins the socket this handler runs for to a room: from now on it receives what is published
   * to the room on the route's `channels` (`{ to: { room } }`). With `presence: true` on the route,
   * the room's sockets hear `{ event: 'presence', data: { room, userId, online: true } }` when the
   * user's first connection joins, and `realtime.online(room)` lists them. Rooms belong to the
   * tenant: two tenants' room `'42'` never meet. Leaving is automatic when the socket closes.
   *
   * @example
   * routes('/clubs').ws('/:clubId/live', {
   *   channels: [clubMessages],
   *   presence: true,
   *   open: (ws) => realtime.join(ws.data.params.clubId),
   * })
   */
  async join(room: string | number): Promise<void> {
    const socket = currentSocket('join')
    const state = socket.state
    const scoped = scopedRoom(room, state.who.tenantId, 'join')
    if (state.rooms.has(scoped) || socket.closed) return
    if (state.rooms.size >= MAX_ROOMS_PER_SOCKET) {
      throw new HttpException(
        `A connection can be in ${MAX_ROOMS_PER_SOCKET} rooms at a time: leave one with realtime.leave() before joining another.`,
        429,
        { code: 'TOO_MANY_ROOMS' },
      )
    }
    const joined = { room: String(room), stops: [] as Stop[] }
    state.rooms.set(scoped, joined)
    for (const channel of socket.channels) {
      joined.stops.push(await deliverTo(socket, state, `${channel.name}@${scoped}`, channel.name))
    }
    const userId = state.who.userId
    if (socket.presence) {
      joined.stops.push(await deliverTo(socket, state, `${PRESENCE}@${scoped}`, 'presence'))
      if (userId && state.provider.presence) {
        watchPresence(socket, true)
        const first = await state.provider.presence.add(scoped, userId, socket.id, PRESENCE_TTL)
        if (first) await announce(state, scoped, { room: joined.room, userId, online: true })
      }
    }
    // closed while joining: undo it
    if (socket.closed || state.rooms.get(scoped) !== joined) {
      state.rooms.set(scoped, joined)
      await leaveScoped(socket, state, scoped)
    }
  },

  /** Takes the socket this handler runs for out of a room (others hear it went offline with `presence`). */
  async leave(room: string | number): Promise<void> {
    const socket = currentSocket('leave')
    await leaveScoped(socket, socket.state, scopedRoom(room, socket.state.who.tenantId, 'leave'))
  },

  /**
   * The ids of the users connected to a room, on every instance (WebSocket routes with
   * `presence: true`; needs a Realtime provider that keeps presence, such as @temenosjs/redis, when
   * there is more than one instance). Works anywhere: a route, a job, a socket handler.
   */
  async online(room: string | number, options: { tenantId?: string } = {}): Promise<string[]> {
    const { provider } = providerOf('online')
    if (!provider.presence) {
      throw new TemenosConfigError(
        'realtime.online(): the Realtime plugin keeps no presence. Use @temenosjs/redis, or a provider with `presence`.',
      )
    }
    const tenantId = options.tenantId ?? currentTenant() ?? undefined
    return [...(await provider.presence.list(scopedRoom(room, tenantId, 'online')))]
  },

  /**
   * Closes a user's open WebSockets and streams, on every instance: call it when the user logs
   * out, is banned or loses the access the connection was opened with, since an open connection
   * is not asked for its login again. With `tenantId`, only the user's connections in that tenant.
   * A socket is closed with code 1008 and the reason `logged out`; the client may connect again
   * and then passes the route's login and access rules like any new connection.
   *
   * @example
   * await realtime.disconnect({ userId: member.id })
   */
  async disconnect(who: { userId: string | number; tenantId?: string }): Promise<void> {
    const { provider } = providerOf('disconnect')
    const userId = who?.userId
    if ((typeof userId !== 'string' && typeof userId !== 'number') || String(userId) === '') {
      throw new TemenosConfigError(
        'realtime.disconnect(): give the user whose connections to close, such as { userId: member.id }.',
      )
    }
    await provider.publish({
      id: messageId(),
      channel: CONTROL,
      data: {
        disconnect: {
          userId: String(userId),
          ...(who.tenantId !== undefined && { tenantId: String(who.tenantId) }),
        },
      },
    })
  },

  /**
   * Opens a Server-Sent Events response for the person making the request. Return it from a route
   * handler. The route's own access rules decide who may listen; a message sent with `to` reaches
   * only that user's or tenant's streams. Closes when the browser leaves or the app shuts down.
   */
  async stream<const Schema extends TSchema>(
    channel: ChannelDefinition<Schema>,
    request: Request,
    options: StreamOptions = {},
  ): Promise<Response> {
    const { registry, provider } = providerOf('stream')
    const heartbeat = toMilliseconds(options.heartbeat ?? 15, 'realtime.stream() heartbeat')
    if (!(heartbeat >= 1000)) {
      throw new TemenosConfigError('realtime.stream(): heartbeat is 1 second or more.')
    }
    const who = listenerNow()
    const allowed = allowedFor(who)
    // tracked before the first wait, so a disconnect that arrives while the stream is still being
    // opened ends it too
    let end: () => void = () => {}
    let endedEarly = false
    const connection: Connection = {
      who,
      end: () => {
        endedEarly = true
        end()
      },
    }
    track(registry, connection)
    const notOpened = (error: unknown): never => {
      untrack(registry, connection)
      throw error
    }
    await hearDisconnects(registry, provider).catch(notOpened)
    const until = await loginEnd(registry, request, who)
    const requestId = getContext()?.requestId
    const streams = openStreams.get(registry) ?? new Set<Open>()
    openStreams.set(registry, streams)

    // subscribe before answering, so nothing sent right after the browser connects is missed
    let pending: RealtimeMessage[] = []
    let sink: ((text: string) => void) | undefined
    /** Ids sent from the replay: with Redis the same message can still arrive live just after. */
    let replayed: Set<string> | undefined
    const key =
      options.room === undefined
        ? channel.name
        : `${channel.name}@${scopedRoom(options.room, currentTenant() ?? undefined, 'stream')}`
    const unsubscribe = await Promise.resolve(
      provider.subscribe(key, (message) => {
        if (!allowed(message)) return
        if (replayed?.delete(message.id)) return
        if (sink) sink(frame(message))
        else pending.push(message)
      }),
    ).catch(notOpened)

    // a browser that reconnects says the last id it saw: send what it missed, if still kept
    // (or an `event: resync` first when more went by than is kept)
    const lastId = request.headers.get('last-event-id')?.trim()
    let resync = false
    if (lastId && provider.recent) {
      const kept = await Promise.resolve()
        .then(() => provider.recent?.(key) ?? [])
        .catch((error: unknown) => {
          registry.logger.warn('realtime: could not read recent messages to replay', {
            channel: channel.name,
            err: error,
          })
          return undefined
        })
      const since = missedSince(kept, lastId)
      resync = since.gap
      const live = new Set(pending.map((message) => message.id))
      const missed = since.missed.filter((m) => allowed(m) && !live.has(m.id))
      if (missed.length > 0) replayed = new Set(missed.map((m) => m.id))
      pending = [...missed, ...pending]
    }

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false
        let timer: ReturnType<typeof setInterval> | undefined
        const handle: Open = { close: () => end() }
        end = () => {
          if (closed) return
          closed = true
          clearInterval(timer)
          streams.delete(handle)
          untrack(registry, connection)
          request.signal.removeEventListener('abort', end)
          Promise.resolve(unsubscribe()).catch(() => {})
          try {
            controller.close()
          } catch {}
        }
        const send = (text: string) => {
          if (closed) return
          controller.enqueue(encoder.encode(text))
          if ((controller.desiredSize ?? 0) < -MAX_QUEUED) {
            registry.logger.warn('realtime client is not reading; closing its stream', {
              channel: channel.name,
              requestId,
              unreadMessages: -(controller.desiredSize ?? 0),
            })
            countSlowClient('sse')
            end()
          }
        }
        streams.add(handle)
        request.signal.addEventListener('abort', end)
        send('retry: 3000\n\n')
        // no id: the browser keeps the last one it saw
        if (resync) send(`event: ${RESYNC}\ndata: {}\n\n`)
        for (const message of pending.splice(0)) send(frame(message))
        sink = send
        timer = setInterval(() => send(': keep-alive\n\n'), heartbeat)
        track(registry, connection, until)
        if (request.signal.aborted || endedEarly) end()
      },
      cancel() {
        end()
      },
    })
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
      },
    })
  },
}
