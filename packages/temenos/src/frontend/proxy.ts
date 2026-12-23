import {
  ADDRESS_HEADERS,
  apiAddress,
  basePath,
  cleanAddress,
  isUnder,
  trustedProxies,
  unreachable,
  visitorAddress,
} from './server'

/** Options of `apiProxy()`. None is needed when `API_URL` is set and the route is `/api/*`. */
export interface ApiProxyOptions {
  /** The API's address as the site's server reaches it. Default: the `API_URL` environment variable. */
  url?: string
  /** The address used while `API_URL` is not set, except in production. Default `http://localhost:3000`. */
  devUrl?: string
  /** Where the route is on the site. It is taken off: `/api/books` calls `/books`. Default `'/api'`. */
  base?: string
  /**
   * Paths sent on as they are, for API routes that have the base in their own path. Better Auth's
   * do: `['/api/auth']`.
   */
  keep?: readonly string[]
  /**
   * How many proxies stand in front of the site and write `X-Forwarded-For` (a CDN, a load balancer,
   * the host's own edge): `true` or `1` for one. The visitor's address is then read from that header
   * and sent to the API. Default: the `TRUST_PROXY` environment variable of the site's server, else
   * `false`: the header is the visitor's own word and is dropped, so nobody can choose the address
   * the API counts and logs them by.
   */
  trustProxy?: boolean | number
}

/** What a kit knows about one request, given as the second argument of the route. */
export interface ApiProxyRequest {
  /**
   * The visitor's address as the site's server saw the connection, in a kit that tells
   * (`getClientAddress` in SvelteKit, `clientAddress` in Astro), or a function that answers it; one
   * that throws counts as not known. Used when no proxy is trusted (`trustProxy`) or the proxy's
   * header is missing: behind a proxy the connection is the proxy's, not the visitor's.
   */
  address?: string | null | undefined | (() => string | null | undefined)
}

/** The address a kit gave, or `undefined`: some kits throw where they cannot know it. */
function kitAddress(from: ApiProxyRequest | undefined): string | undefined {
  try {
    const given = typeof from?.address === 'function' ? from.address() : from?.address
    return cleanAddress(given)
  } catch {
    return undefined
  }
}

/** Headers of one connection, never passed on. */
const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]

/**
 * The API's own operational routes: for probes and scrapers inside the network, not for visitors.
 * So are its API reference (`/docs`) and the routes services call each other on (`/internal`).
 */
const CLOSED = ['/health', '/ready', '/metrics', '/heap', '/docs', '/internal']

/** A path as the API's router reads it, so that `/%6detrics` counts as `/metrics`. */
function decoded(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

const NO_BODY = new Set([101, 204, 205, 304])

function failure(status: number, body: object): Response {
  return new Response(JSON.stringify({ ...body }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/**
 * `X-Forwarded-Host` of the site, so the API can tell the site's own pages from another site's. The
 * API's CSRF check trusts it, so it is this server's to say: what the visitor wrote in that header
 * counts only when a proxy in front of the site is trusted to have written it (`trustProxy`).
 */
function siteHost(request: Request, url: URL, proxies: number): string {
  const forwarded = proxies > 0 ? request.headers.get('x-forwarded-host') : null
  return forwarded?.split(',').pop()?.trim() || request.headers.get('host') || url.host
}

/**
 * Passes the requests of one route of your site (`/api/*`) on to the API, so the browser only ever
 * talks to the site: login cookies are first-party, there is no CORS to set up, and the API's
 * address stays private. Works in every kit whose routes take a `Request` and return a `Response`.
 *
 * Bodies and answers are streamed (uploads, downloads, Server-Sent Events), redirects and every
 * `Set-Cookie` reach the browser, and a call ends when the browser leaves. An API that cannot be
 * reached answers `502 API_UNREACHABLE` in the standard error body. `/health`, `/ready`, `/metrics`,
 * `/heap`, `/docs` and `/internal/*` are not passed on (open the API reference on the API's own
 * address). An answer to a request with a cookie or `Authorization` gets `Cache-Control: no-store`
 * unless the API set its own. WebSockets cannot go through it: connect them to the API itself.
 *
 * The API is told the visitor's address in `X-Forwarded-For` only when the site knows it: from the
 * proxies in front of the site (`trustProxy`, or `TRUST_PROXY` on the site's server) or from the kit
 * (the second argument). What the visitor wrote in that header is never passed on.
 *
 * @example
 * // Next.js: src/app/api/[...path]/route.ts
 * import { apiProxy } from 'temenos/frontend'
 *
 * const proxy = apiProxy()
 * export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT }
 */
export function apiProxy(
  options: ApiProxyOptions = {},
): (request: Request, from?: ApiProxyRequest) => Promise<Response> {
  const base = basePath(options.base ?? '/api', 'apiProxy()')
  const keep = (options.keep ?? []).map((path) => basePath(path, 'apiProxy({ keep })'))

  return async (request, from) => {
    const url = new URL(request.url)
    const requestId = request.headers.get('x-request-id')
    const kept = keep.some((prefix) => isUnder(url.pathname, prefix))
    const path = kept
      ? url.pathname
      : isUnder(url.pathname, base)
        ? url.pathname.slice(base.length) || '/'
        : url.pathname
    if (CLOSED.some((closed) => isUnder(decoded(path).replace(/^\/+/, '/'), closed))) {
      return failure(404, {
        statusCode: 404,
        error: 'Not Found',
        message: 'Not found',
        code: 'NOT_FOUND',
        requestId: requestId ?? '',
      })
    }

    const headers = new Headers(request.headers)
    for (const name of (headers.get('connection') ?? '').split(',')) {
      if (name.trim()) headers.delete(name.trim())
    }
    for (const name of HOP_BY_HOP) headers.delete(name)
    headers.delete('host')
    // where the request came from is this server's to say, not the visitor's
    const proxies = trustedProxies(options.trustProxy, 'apiProxy()')
    const address =
      visitorAddress(request.headers.get('x-forwarded-for'), proxies) ?? kitAddress(from)
    for (const name of ADDRESS_HEADERS) headers.delete(name)
    if (address) headers.set('x-forwarded-for', address)
    headers.delete('content-length')
    // the runtime would unpack the answer, and the site's own server packs it for the browser
    headers.set('accept-encoding', 'identity')
    headers.set('x-forwarded-host', siteHost(request, url, proxies))
    // the scheme a trusted proxy saw, else the one this server was reached with
    const proto =
      proxies > 0 ? request.headers.get('x-forwarded-proto')?.split(',').pop()?.trim() : ''
    headers.set(
      'x-forwarded-proto',
      proto === 'http' || proto === 'https' ? proto : url.protocol.replace(':', ''),
    )
    // only services of the system sign calls for each other: a visitor's token is never passed on
    headers.delete('x-service-token')
    // a request deadline is for calls between services; a visitor does not set one
    headers.delete('x-timeout-ms')

    const api = apiAddress(options, 'apiProxy()')
    const init: RequestInit & { duplex?: 'half' } = {
      method: request.method,
      headers,
      // a redirect is for the browser to follow (a login at Google), not for this server
      redirect: 'manual',
      signal: request.signal,
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
      init.body = request.body
      init.duplex = 'half'
    }

    let answer: Response
    try {
      // joined as text: `new URL(path, address)` would let `//elsewhere.example` choose the host
      answer = await fetch(`${api}${path}${url.search}`, init)
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 499 })
      console.error(`[temenos] apiProxy(): no answer from ${api} (is API_URL right?)`, error)
      return failure(502, unreachable(requestId))
    }
    const out = new Headers(answer.headers)
    for (const name of HOP_BY_HOP) out.delete(name)
    if (out.has('content-encoding')) {
      // fetch() unpacked it, so these no longer describe the body
      out.delete('content-encoding')
      out.delete('content-length')
    }
    // an answer to a logged-in request is that person's: when the API did not say how it may be
    // cached, a cache between the site and the browser must not keep it for the next visitor
    if (
      !out.has('cache-control') &&
      (request.headers.has('cookie') || request.headers.has('authorization'))
    ) {
      out.set('cache-control', 'no-store')
    }
    return new Response(NO_BODY.has(answer.status) ? null : answer.body, {
      status: answer.status,
      statusText: answer.statusText,
      headers: out,
    })
  }
}
