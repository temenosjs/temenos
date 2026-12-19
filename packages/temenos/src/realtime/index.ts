import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { currentTenant, currentUser } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { Realtime, type RealtimeMessage, type RealtimeProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, warnPerInstance } from '../plugins/registry'
import { memoryRealtime } from './memory'

export { memoryRealtime } from './memory'

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/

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
  return Object.freeze({ name, schema })
}

/** Options of `realtime.publish`. */
export interface PublishOptions {
  /** Only the streams of this user and/or tenant receive it. Leave out to send to every stream of the channel. */
  to?: { userId?: string; tenantId?: string }
}

/** Options of `realtime.stream`. */
export interface StreamOptions {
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

/**
 * Hands the channel's messages that the current user and tenant may see to `deliver`, until the
 * returned function is called. Used by WebSocket routes with `channels` (ADR-126).
 */
export async function listenChannel(
  channel: ChannelDefinition,
  deliver: (message: RealtimeMessage) => void,
): Promise<() => void | Promise<void>> {
  const { provider } = providerOf('stream')
  const allowed = allowedFor(listenerNow())
  return provider.subscribe(channel.name, (message) => {
    if (allowed(message)) deliver(message)
  })
}

/**
 * Hands every message of the channel to `deliver`, whoever it is for: used once per channel and
 * instance by WebSocket routes, which let the server sort messages by topic (ADR-136).
 */
export async function forwardChannel(
  channel: ChannelDefinition,
  deliver: (message: RealtimeMessage) => void,
): Promise<() => void | Promise<void>> {
  const { provider } = providerOf('stream')
  return provider.subscribe(channel.name, deliver)
}

/** Ends every open stream of the app, so a shutdown does not wait for browsers to leave. */
export function closeStreams(registry: Registry): void {
  for (const stream of [...(openStreams.get(registry) ?? [])]) stream.close()
}

const encoder = new TextEncoder()
/** A client that has not read this many queued messages is cut off, so a stalled one cannot grow memory. */
const MAX_QUEUED = 256

function frame(message: RealtimeMessage): string {
  return `id: ${message.id}\nevent: ${message.channel}\ndata: ${JSON.stringify(message.data)}\n\n`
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
    await provider.publish({
      id: crypto.randomUUID(),
      channel: channel.name,
      data: json,
      ...(to && {
        to: {
          ...(to.userId !== undefined && { userId: String(to.userId) }),
          ...(to.tenantId !== undefined && { tenantId: String(to.tenantId) }),
        },
      }),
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
    const allowed = allowedFor(listenerNow())
    const streams = openStreams.get(registry) ?? new Set<Open>()
    openStreams.set(registry, streams)

    // subscribe before answering, so nothing sent right after the browser connects is missed
    let pending: RealtimeMessage[] = []
    let sink: ((text: string) => void) | undefined
    /** Ids sent from the replay: with Redis the same message can still arrive live just after. */
    let replayed: Set<string> | undefined
    const unsubscribe = await provider.subscribe(channel.name, (message) => {
      if (!allowed(message)) return
      if (replayed?.delete(message.id)) return
      if (sink) sink(frame(message))
      else pending.push(message)
    })

    // a browser that reconnects says the last id it saw: send what it missed, if still kept
    const lastId = request.headers.get('last-event-id')?.trim()
    if (lastId && provider.recent) {
      const kept = await Promise.resolve()
        .then(() => provider.recent?.(channel.name) ?? [])
        .catch((error: unknown) => {
          registry.logger.warn('realtime: could not read recent messages to replay', {
            channel: channel.name,
            err: error,
          })
          return [] as RealtimeMessage[]
        })
      const at = kept.findIndex((message) => message.id === lastId)
      if (at >= 0) {
        const live = new Set(pending.map((message) => message.id))
        const missed = kept.slice(at + 1).filter((m) => allowed(m) && !live.has(m.id))
        if (missed.length > 0) replayed = new Set(missed.map((m) => m.id))
        pending = [...missed, ...pending]
      }
    }

    let end: () => void = () => {}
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
            })
            end()
          }
        }
        streams.add(handle)
        request.signal.addEventListener('abort', end)
        send('retry: 3000\n\n')
        for (const message of pending.splice(0)) send(frame(message))
        sink = send
        timer = setInterval(() => send(': keep-alive\n\n'), heartbeat)
        if (request.signal.aborted) end()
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
