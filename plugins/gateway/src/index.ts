import { definePlugin, type RateLimitSetting, routes } from 'temenos'
import { type ForwarderOptions, forwarder, socketForwarder } from 'temenos/services'
import { mergedReference } from './openapi'

/** A route of the gateway: the service it goes to, or that and its own call settings. */
export type GatewayRoute = string | ({ service: string } & ForwarderOptions)

/** Options of `gateway()`. */
export interface GatewayOptions {
  /**
   * Path prefixes and the service each goes to: `{ '/catalog': 'catalog' }` sends
   * `/catalog/books/b1` to the catalog service as `/books/b1`. A trailing `/*` is allowed. A value
   * can be `{ service, timeout, retry, bulkhead, breaker }` to set that service's call settings.
   */
  routes: Readonly<Record<string, GatewayRoute>>
  /**
   * `'verify'` (default): the gateway checks who the user is once, with its own auth plugin, and
   * passes the user on in the service token; the `authorization`, `cookie` and `x-api-key` headers
   * are not passed on. `'pass'`: those headers go on unchanged, for services that check them themselves.
   */
  auth?: 'verify' | 'pass'
  /**
   * The limits on calls through the gateway: one, or a list that all apply (per address, user,
   * API key or tenant, budgets per plan, requests in flight). Default: the app's own
   * (`createApp({ security: { rateLimit } })`); `false` turns it off for these routes.
   */
  rateLimit?: false | RateLimitSetting
  /** Merge every service's API reference into the gateway's `/docs`. Default `true`. */
  docs?: boolean
}

/** First path segments a service serves that are never reachable from outside. */
const CLOSED = new Set(['health', 'ready', 'metrics', 'heap', 'docs', 'internal'])

const notFound = (path: string) =>
  Response.json(
    {
      statusCode: 404,
      error: 'Not Found',
      message: `No route ${path}`,
      code: 'NOT_FOUND',
    },
    { status: 404 },
  )

interface Target {
  readonly prefix: string
  readonly service: string
  readonly settings: ForwarderOptions
  readonly send: (request: Request, path: string) => Promise<Response>
}

function targetsOf(options: GatewayOptions): Target[] {
  if (!options || typeof options.routes !== 'object' || options.routes === null) {
    throw new Error(
      "gateway({ routes }): give the path prefixes and their services, such as { '/catalog': 'catalog' }.",
    )
  }
  const entries = Object.entries(options.routes)
  if (entries.length === 0) {
    throw new Error('gateway({ routes }): give at least one route.')
  }
  const seen = new Set<string>()
  return entries.map(([given, route]) => {
    const prefix = given.replace(/\/\*$/, '').replace(/\/+$/, '')
    if (!/^(\/[a-z0-9][a-z0-9._-]*)+$/.test(prefix)) {
      throw new Error(
        `gateway({ routes }): '${given}' must be a path such as '/catalog' (lower-case segments, optionally ending in /*).`,
      )
    }
    if (seen.has(prefix)) {
      throw new Error(`gateway({ routes }): '${prefix}' is given twice.`)
    }
    seen.add(prefix)
    const { service, ...settings } = typeof route === 'string' ? { service: route } : route
    if (typeof service !== 'string') {
      throw new Error(
        `gateway({ routes }): '${given}' needs the name of a service, such as 'catalog'.`,
      )
    }
    return { prefix, service, settings, send: forwarder(service, settings) }
  })
}

/**
 * The path a service is asked for: the request's path without the gateway prefix, with runs of `/`
 * made one. The service is sent exactly this, so what is checked here is what it routes: `fetch`
 * would otherwise turn `//internal` into `/internal` after the check.
 */
function restOf(url: URL, target: { prefix: string }): string {
  return (url.pathname.slice(target.prefix.length) || '/').replace(/\/{2,}/g, '/')
}

/** Is the first segment of `rest` one of the routes a gateway never passes on? Read as a router would decode it. */
function closed(rest: string): boolean {
  const first = rest.split('/')[1] ?? ''
  if (CLOSED.has(first)) return true
  try {
    return CLOSED.has(decodeURIComponent(first))
  } catch {
    return false
  }
}

/**
 * The edge of a system: one public entry point in front of its services. Each path prefix goes to
 * one service, with the prefix taken off. The user is checked once here (`auth: 'verify'`, with the
 * gateway app's own auth plugin) and passed on in a signed service token; the services' `internal`,
 * health, readiness, metrics and docs routes are never reachable through it. Calls go through the
 * same timeout, retries, circuit breaker and limit of calls in flight as `service()` clients, and
 * the gateway's `/docs` shows every service's API under its prefix. Event streams (SSE) are passed
 * on as they arrive, and WebSockets are joined to the service's own WebSocket route, with the user
 * in the service token.
 *
 * The gateway is a Temenos JS app of its own: give it a service name and the system's
 * `SERVICE_SECRET`; each service's address comes from `<NAME>_URL` (or the workspace in
 * development). For a typed frontend client over the whole system, see `SystemApp` in
 * `temenos/services`.
 *
 * @example
 * // services/gateway/src/app.ts
 * import { gateway } from '@temenosjs/gateway'
 * import { jwt } from '@temenosjs/jwt'
 *
 * export const app = createApp({ service: { name: 'gateway' } })
 *   .use(jwt({ jwks: env.MEMBERS_URL + '/.well-known/jwks.json' }))
 *   .use(gateway({
 *     routes: { '/catalog': 'catalog', '/loans': 'loans', '/members': 'members' },
 *     rateLimit: { max: 120, per: '1m', by: 'user' },
 *   }))
 */
export function gateway(options: GatewayOptions) {
  const targets = targetsOf(options)
  const auth = options.auth ?? 'verify'
  if (auth !== 'verify' && auth !== 'pass') {
    throw new Error(`gateway({ auth }): 'verify' or 'pass', got '${String(auth)}'.`)
  }
  const pass = (target: Target) => async (request: Request) => {
    const url = new URL(request.url)
    const rest = restOf(url, target)
    if (closed(rest)) return notFound(url.pathname)
    let outgoing = request
    if (auth === 'verify') {
      const headers = new Headers(request.headers)
      // the user travels in the service token: no service behind the gateway sees the credential
      headers.delete('authorization')
      headers.delete('cookie')
      headers.delete('x-api-key')
      // a new request from its parts: Bun 1.4 keeps the original headers in `new Request(request,
      // { headers })` when the new set is empty, which would pass the credential on after all
      const method = request.method.toUpperCase()
      outgoing = new Request(request.url, {
        method,
        headers,
        signal: request.signal,
        ...(method !== 'GET' && method !== 'HEAD' && { body: request.body, duplex: 'half' }),
      } as RequestInit)
    }
    return target.send(outgoing, rest)
  }
  /** A browser's WebSocket, passed on to the service under the prefix (ADR-126). */
  const socket = (target: Target) => {
    const rest = (url: URL) => restOf(url, target)
    return {
      ...socketForwarder(target.service, {
        ...(target.settings.url !== undefined && { url: target.settings.url }),
        ...(target.settings.timeout !== undefined && { timeout: target.settings.timeout }),
        credentials: auth === 'pass',
        path: rest,
      }),
      beforeHandle: ({ request }: { request: Request }) => {
        const url = new URL(request.url)
        if (closed(rest(url))) return notFound(url.pathname)
      },
      detail: { hide: true },
      ...(options.rateLimit !== undefined ? { rateLimit: options.rateLimit } : {}),
    }
  }
  const routeOptions = {
    parse: 'none' as const,
    detail: { hide: true },
    ...(options.rateLimit !== undefined ? { rateLimit: options.rateLimit } : {}),
  }
  return definePlugin({
    name: 'gateway',
    temenos: '^1',
    routes: () => {
      let module = routes('', { public: true, tag: 'Gateway' })
      for (const target of targets) {
        const handler = pass(target)
        module = module
          .all(target.prefix, ({ request }) => handler(request), routeOptions as never)
          .all(`${target.prefix}/*`, ({ request }) => handler(request), routeOptions as never)
          .ws(`${target.prefix}/*`, socket(target) as never)
      }
      return module
    },
    ...(options.docs === false ? {} : { openapi: () => mergedReference(targets) }),
  })()
}
