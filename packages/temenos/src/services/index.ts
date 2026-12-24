import { type Treaty, treaty } from '@elysiajs/eden'
import type { AnyElysia } from 'elysia'
import { currentTenant, currentUser, getContext } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { BUDGET_HEADER, requestDeadline } from '../elysia/timeout'
import { TemenosConfigError } from '../errors/config-error'
import { type HttpRetry, send } from '../http'
import { type CircuitBreakerOptions, CircuitOpenError, circuitBreaker } from '../http/breaker'
import { HttpError } from '../http/error'
import { logger } from '../logger'
import { findWorkspaceFile, readWorkspace } from '../workspace/load'

export type { OperationalPath, SystemApp, SystemClient } from '../elysia/system-client'

import { pipeSocket } from '../elysia/ws-proxy'
import { type LocalService, localFetch, localServices } from './local'
import { assertServiceName, urlVariable } from './names'
import { declareService, markServiceError, ownServiceName } from './registry'
import { forwardStream, wantsStream } from './stream'
import { callerOf, SERVICE_TOKEN_HEADER, serviceSecrets, signServiceToken } from './token'

/** Options of `service()`. Every one has a default; most apps pass none. */
export interface ServiceOptions {
  /**
   * The service's address, such as `'http://catalog:3000'`. Default: the `<NAME>_URL` environment
   * variable (`CATALOG_URL`), and in development the service's port in `temenos.workspace.ts`.
   */
  url?: string
  /** How long one try may take. Default `'3s'`. */
  timeout?: Duration
  /**
   * Retries of a failed call: `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` (and `POST`/`PATCH` sent
   * with an `Idempotency-Key` header) retry on a network failure, a timeout, `408`, `429`, `502`,
   * `503` and `504`. Default 3 tries in all; `false` never retries.
   */
  retry?: false | HttpRetry
  /**
   * Calls to this service that may run at once from this process. One more is refused at once
   * (`503 SERVICE_BUSY`), so a slow service cannot use up the caller. Default 100.
   */
  bulkhead?: number
  /**
   * The circuit breaker of calls to this service: after `failures` failed calls within `within`,
   * calls are refused at once (`503 CIRCUIT_OPEN`) for `resetAfter`. Default 5 within `'30s'`,
   * open for `'15s'`. A `4xx` answer is not a failure. `false` turns it off.
   */
  breaker?: false | Pick<CircuitBreakerOptions, 'failures' | 'within' | 'resetAfter'>
}

/** The typed client `service()` returns: the other service's routes, as in its `App` type. */
export type ServiceClient<App extends AnyElysia> = Treaty.Create<App>

/** A client's state: its breaker and its calls in flight. Make one client per service and share it. */
interface Target {
  readonly guard: (<T>(work: () => Promise<T>) => Promise<T>) | undefined
  readonly bulkhead: number
  active: number
}

const workspaces = new Map<string, ReturnType<typeof readWorkspace> | undefined>()
const warned = new Set<string>()

function warnOnce(key: string, message: string, fields?: Record<string, unknown>) {
  if (warned.has(key)) return
  warned.add(key)
  logger.warn(message, fields)
}

function checkUrl(value: string, where: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TemenosConfigError(
      `${where}: '${value}' is not an address. Use the scheme, host and port, such as 'http://catalog:3000'.`,
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TemenosConfigError(`${where}: '${value}' must start with http:// or https://.`)
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** Finds a service's address. The environment is read on every call (parsed once per value). */
function locator(name: string, explicit: string | undefined): () => string {
  if (explicit !== undefined) {
    const fixed = checkUrl(explicit, `service('${name}', { url })`)
    return () => fixed
  }
  const variable = urlVariable(name)
  let seen: { raw: string; url: string } | undefined
  let fromWorkspace: string | undefined
  return () => {
    const raw = process.env[variable]
    if (raw) {
      if (seen?.raw !== raw) seen = { raw, url: checkUrl(raw, variable) }
      return seen.url
    }
    if (fromWorkspace) return fromWorkspace
    if (process.env.NODE_ENV !== 'production') {
      const file = findWorkspaceFile(process.cwd())
      if (file) {
        if (!workspaces.has(file)) workspaces.set(file, readWorkspace(file))
        const port = workspaces.get(file)?.services[name]?.port
        if (port !== undefined) {
          fromWorkspace = `http://localhost:${port}`
          return fromWorkspace
        }
      }
    }
    throw new TemenosConfigError(
      `service('${name}'): no address for the '${name}' service. Set ${variable} (such as http://${name}:3000), ` +
        'or pass { url }. In development a service listed in temenos.workspace.ts is found on its port.',
    )
  }
}

const NO_BODY = new Set([101, 204, 205, 304])

/** An answer made here, for a call that never got one: the standard error body. */
function localFailure(status: number, code: string, message: string, retryAfter?: number) {
  const body = {
    statusCode: status,
    error: status === 504 ? 'Gateway Timeout' : 'Service Unavailable',
    message,
    code,
    requestId: getContext()?.requestId ?? '',
  }
  const headers = new Headers({ 'content-type': 'application/json' })
  if (retryAfter !== undefined) headers.set('retry-after', String(retryAfter))
  return new Response(JSON.stringify(body), { status, headers })
}

function targetOf(name: string, options: ServiceOptions): Target {
  const bulkhead = options.bulkhead ?? 100
  if (!Number.isInteger(bulkhead) || bulkhead < 1) {
    throw new TemenosConfigError(
      `service('${name}', { bulkhead }): a whole number of calls, 1 or more, got ${String(bulkhead)}.`,
    )
  }
  const breaker =
    options.breaker === false
      ? undefined
      : circuitBreaker(async () => undefined, { name: `service ${name}`, ...options.breaker })
  return { guard: breaker?.guard, bulkhead, active: 0 }
}

/** The headers of a call: the caller's token for `to`, acting for the current user. */
function tokenHeader(to: string, edge = false): string | undefined {
  const from = ownServiceName()
  const secret = serviceSecrets()[0]
  if (from && secret)
    return signServiceToken(
      { from, to, user: currentUser(), edge, tenant: currentTenant() },
      secret,
    )
  warnOnce(
    `token:${to}`,
    `calls to '${to}' carry no service token: ${from ? 'SERVICE_SECRET is not set' : 'this app has no service name (createApp({ service: { name } }) or SERVICE_NAME)'}`,
  )
  return undefined
}

/** Eden needs an absolute address to build paths on; the fetcher swaps it for the real one. */
const placeholder = (name: string) => `http://${name}.service`

/**
 * A call to a service goes to that service only. A redirect is handed back as the answer (a gateway
 * passes it on to the browser): following it would send the call, with its service token, wherever
 * the answer points.
 */
const direct = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  fetch(input, { ...init, redirect: 'manual' })) as typeof fetch

function fetcherFor(
  name: string,
  options: ServiceOptions,
  url: () => string,
  edge = false,
): typeof fetch {
  const timeout = options.timeout ?? '3s'
  toMilliseconds(timeout, `service('${name}') timeout`)
  const target = targetOf(name, options)
  const call = async (input: string | URL | Request, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    const token = tokenHeader(name, edge)
    if (token) headers.set(SERVICE_TOKEN_HEADER, token)
    const idempotencyKey = headers.get('idempotency-key') ?? undefined
    headers.delete('idempotency-key')
    if (target.active >= target.bulkhead) {
      logger.warn('service call refused: too many calls in flight', {
        service: name,
        limit: target.bulkhead,
      })
      return localFailure(
        503,
        'SERVICE_BUSY',
        `'${name}' already has ${target.bulkhead} calls in flight from this service`,
      )
    }
    target.active++
    const address =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    // a service answered in this process (a system test) needs no address
    const local: LocalService | undefined = localServices.get(name)
    // the base is resolved here, so a missing address fails this call, not the import
    const base = local ? placeholder(name) : url()
    const absolute = `${base}${address.slice(placeholder(name).length)}`
    const work = () =>
      send(
        method,
        absolute,
        {
          headers: Object.fromEntries(headers),
          ...(init.body != null && { body: init.body }),
          timeout,
          ...(options.retry !== undefined && { retry: options.retry }),
          ...(idempotencyKey !== undefined && { idempotencyKey }),
        },
        undefined,
        Number.POSITIVE_INFINITY,
        local ? localFetch(local) : direct,
        // inside a request: no more time than the request has left, and the callee is told (ADR-123)
        requestDeadline(getContext()),
        BUDGET_HEADER,
      )
    try {
      const answer = await (target.guard ? target.guard(work) : work())
      return new Response(NO_BODY.has(answer.status) ? null : answer.bytes(), {
        status: answer.status,
        headers: answer.headers,
      })
    } catch (error) {
      if (error instanceof HttpError && error.reason === 'status' && error.status !== undefined) {
        return new Response(NO_BODY.has(error.status) ? null : (error.body ?? null), {
          status: error.status,
          headers: error.headers ?? {},
        })
      }
      if (error instanceof CircuitOpenError) {
        return localFailure(503, 'CIRCUIT_OPEN', error.message, error.retryAfter)
      }
      if (error instanceof HttpError && error.reason === 'timeout') {
        return localFailure(504, 'SERVICE_TIMEOUT', `'${name}' did not answer in time`)
      }
      if (error instanceof HttpError) {
        return localFailure(503, 'SERVICE_UNAVAILABLE', `'${name}' could not be reached`)
      }
      throw error
    } finally {
      target.active--
    }
  }
  return call as typeof fetch
}

/**
 * Wraps Eden's client so the `error` of each answer is known as a service call's: thrown from a
 * handler (`if (error) throw error`), it answers `503` (or `502` for a `4xx`) instead of `500`.
 */
function tagged<T extends object>(client: T, name: string): T {
  return new Proxy(client, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      return (typeof value === 'function' || typeof value === 'object') && value !== null
        ? tagged(value as object, name)
        : value
    },
    apply(target, self, args) {
      const result = Reflect.apply(target as (...a: unknown[]) => unknown, self, args)
      if (result instanceof Promise) {
        return result.then((answer: { error?: unknown; status?: number }) => {
          if (answer && typeof answer.error === 'object' && answer.error !== null) {
            markServiceError(answer.error, name, answer.status ?? 0)
          }
          return answer
        })
      }
      return (typeof result === 'function' || typeof result === 'object') && result !== null
        ? tagged(result as object, name)
        : result
    },
  })
}

/**
 * A typed client of another service of the system. Import that service's `App` type and call its
 * routes as in a test: data, the callee's own error codes and inputs are all typed.
 *
 * By default every call has a 3 s timeout, retries safe calls with backoff, goes through the
 * client's circuit breaker and its limit of 100 calls in flight, and carries the request id, the
 * trace and a signed service token naming the current user. Make one client per service in a
 * shared file, so every module's calls share that breaker and limit. A call that gets no answer (timeout,
 * unreachable, circuit open, too many in flight) gets a `503`/`504` error answer with the standard
 * body; `throw error` in a handler then answers `503 SERVICE_UNAVAILABLE`.
 *
 * The address comes from `<NAME>_URL` (`CATALOG_URL`), or in development from the service's port in
 * `temenos.workspace.ts`. With `NODE_ENV=production` the app checks it when it starts.
 *
 * @example
 * import { service } from 'temenos/services'
 * import type { App as CatalogApp } from '@library/catalog'
 *
 * const catalog = service<CatalogApp>('catalog')
 *
 * const { data: book, error } = await catalog.books({ id: input.bookId }).get()
 * if (error?.value.code === 'NOT_FOUND') throw LoanError.BOOK_NOT_FOUND()
 * if (error) throw error
 */
export function service<const App extends AnyElysia>(
  name: string,
  options: ServiceOptions = {},
): ServiceClient<App> {
  assertServiceName(name, 'service()')
  const url = locator(name, options.url)
  declareService(name, () => void url())
  const client = treaty<App>(placeholder(name), { fetcher: fetcherFor(name, options, url) })
  return tagged(client, name) as ServiceClient<App>
}

/**
 * The service that made the current request (its token was checked), or `null` for a request
 * that did not come from another service of the system.
 */
export function callerService(): string | null {
  return callerOf(getContext())
}

/** Headers that belong to one connection, never passed on. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
])

/** Options of `forwarder()`: those of `service()`. */
export type ForwarderOptions = ServiceOptions

/**
 * Passes requests from outside the system on to one service, for a gateway. Each call goes through
 * the same address lookup, timeout, retries, circuit breaker and limit of calls in flight as a
 * `service()` client, and carries a service token that names the current user and marks the call
 * as coming from outside: the service sees the user, and its `internal` routes refuse the call.
 * The answer is returned as it came (the service's own status, headers and body).
 *
 * @example
 * import { forwarder } from 'temenos/services'
 *
 * const catalog = forwarder('catalog')
 * app.all('/catalog/*', ({ request, params }) => catalog(request, `/${params['*']}`))
 */
export function forwarder(
  name: string,
  options: ForwarderOptions = {},
): (request: Request, path: string) => Promise<Response> {
  assertServiceName(name, 'forwarder()')
  const url = locator(name, options.url)
  declareService(name, () => void url())
  const call = fetcherFor(name, options, url, true)
  return async (request, path) => {
    if (!path.startsWith('/')) {
      throw new TemenosConfigError(
        `forwarder('${name}'): the path must start with /, got '${path}'.`,
      )
    }
    const headers = new Headers()
    request.headers.forEach((value, key) => {
      if (!HOP_BY_HOP.has(key)) headers.set(key, value)
    })
    // the id this app gave the request, not what the caller wrote in the header
    const requestId = getContext()?.requestId
    if (requestId) headers.set('x-request-id', requestId)
    // the time left is this app's to say (the call adds it), never what the caller wrote
    headers.delete(BUDGET_HEADER)
    if (wantsStream(request)) return streamTo(name, options, url, request, path, headers)
    const method = request.method.toUpperCase()
    const body =
      method === 'GET' || method === 'HEAD'
        ? undefined
        : new Uint8Array(await request.arrayBuffer())
    const query = new URL(request.url).search
    const answer = await call(`${placeholder(name)}${path}${query}`, {
      method,
      headers,
      ...(body && body.byteLength > 0 ? { body } : {}),
    })
    // the body was read whole, so its encoding and length headers no longer describe it
    const out = new Headers(answer.headers)
    out.delete('content-encoding')
    out.delete('content-length')
    out.delete('transfer-encoding')
    return new Response(answer.body, { status: answer.status, headers: out })
  }
}

/** An event stream through a gateway: sent on as it arrives (ADR-125). */
function streamTo(
  name: string,
  options: ForwarderOptions,
  url: () => string,
  request: Request,
  path: string,
  headers: Headers,
): Promise<Response> {
  const token = tokenHeader(name, true)
  if (token) headers.set(SERVICE_TOKEN_HEADER, token)
  const local = localServices.get(name)
  let base: string
  try {
    base = local ? placeholder(name) : url()
  } catch (error) {
    return Promise.reject(error)
  }
  return forwardStream({
    name,
    url: `${base}${path}${new URL(request.url).search}`,
    headers,
    signal: request.signal,
    timeout: toMilliseconds(options.timeout ?? '3s', `forwarder('${name}') timeout`),
    fetch: local ? localFetch(local) : fetch,
    fail: (status, code, message) => localFailure(status, code, message),
  })
}

/** Options of `socketForwarder()`: those of `forwarder()`, and what to pass on. */
export interface SocketForwarderOptions extends Pick<ServiceOptions, 'url' | 'timeout'> {
  /** The service's path for a browser's request. Default: the request's own path. */
  path?: (url: URL) => string
  /**
   * Pass the browser's `cookie`, `authorization` and `x-api-key` headers on, for services that check
   * them themselves. Default `false`: the user goes in the service token only.
   */
  credentials?: boolean
}

/** Headers that carry the browser's own login, passed on only with `credentials`. */
const CREDENTIALS = new Set(['cookie', 'authorization', 'x-api-key'])

/** Browser headers that describe the browser's own connection, never passed on. */
const SOCKET_OWN = new Set([
  ...HOP_BY_HOP,
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
])

/**
 * The options of a WebSocket route that passes the socket on to one service, for a gateway: give
 * them to `.ws()`. The service's socket is opened with a service token that names the user the
 * route let in (marked as coming from outside, like `forwarder()`), and messages go both ways
 * untouched until either side closes. The service's own WebSocket route checks the user, role and
 * messages. Needs the service's address (`<NAME>_URL` or `url`); a service answered inside the
 * process (`testSystem`) cannot take a socket.
 *
 * @example
 * import { socketForwarder } from 'temenos/services'
 *
 * routes('', { public: true }).ws('/loans/*', socketForwarder('loans', {
 *   path: (url) => url.pathname.slice('/loans'.length),
 * }))
 */
export function socketForwarder(name: string, options: SocketForwarderOptions = {}) {
  assertServiceName(name, 'socketForwarder()')
  const url = locator(name, options.url)
  declareService(name, () => void url())
  const timeout = toMilliseconds(options.timeout ?? '3s', `socketForwarder('${name}') timeout`)
  const stops = new WeakMap<object, () => void>()
  return {
    /** The service limits its own messages. */
    messageLimit: false as const,
    open(ws: { raw: object; data: { request: Request } }) {
      const request = ws.data.request
      const headers: Record<string, string> = {}
      request.headers.forEach((value, key) => {
        if (SOCKET_OWN.has(key)) return
        if (!options.credentials && CREDENTIALS.has(key)) return
        // a deadline is given by a service, never by the visitor whose socket this is
        if (key === BUDGET_HEADER) return
        headers[key] = value
      })
      const requestId = getContext()?.requestId
      if (requestId) headers['x-request-id'] = requestId
      const token = tokenHeader(name, true)
      if (token) headers[SERVICE_TOKEN_HEADER] = token
      const incoming = new URL(request.url)
      const path = options.path ? options.path(incoming) : incoming.pathname
      const address = `${url().replace(/^http/, 'ws')}${path.startsWith('/') ? path : `/${path}`}${incoming.search}`
      const protocols = (request.headers.get('sec-websocket-protocol') ?? '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
      const upstream = new WebSocket(address, {
        headers,
        ...(protocols.length > 0 && { protocols }),
      } as never)
      stops.set(ws.raw, pipeSocket(ws as never, upstream, timeout))
    },
    close(ws: { raw: object }) {
      stops.get(ws.raw)?.()
      stops.delete(ws.raw)
    },
  }
}
