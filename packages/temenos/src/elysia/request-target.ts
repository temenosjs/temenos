import type { AnyElysia } from 'elysia'
import type { AppConfig } from '../app/config'
import { BadRequestException } from '../errors'
import { markSync } from './sync-hook'

type Internals = {
  config: {
    handler?: { standardHostname?: boolean }
    serve?: { tls?: unknown }
  }
  listen: (options: unknown, callback?: unknown) => unknown
  handle: (request: Request) => Promise<Response>
  server?: unknown
}

/** Elysia 1.4 looks for the path from this position of `request.url`: its two settings. */
const offsetOf = (app: Internals): number =>
  (app.config.handler?.standardHostname ?? true) ? 11 : 7

const hasTls = (options: unknown): boolean =>
  typeof options === 'object' && options !== null && Boolean((options as { tls?: unknown }).tls)

const HTTP = 'http://'
const HTTPS = 'https://'

/**
 * Where the path of `url` starts, or -1 when the router would not read the same path as
 * `new URL(url).pathname`. `offset` is where the router starts looking.
 */
export function pathStart(url: string, offset: number): number {
  const host = url.startsWith(HTTP) ? HTTP.length : url.startsWith(HTTPS) ? HTTPS.length : -1
  // no scheme: the server could not build an address (no Host header, or one it does not accept)
  if (host === -1) return -1
  const start = url.indexOf('/', host)
  if (start <= host) return -1
  // the host part holds only a host: nothing in it may end it earlier for one reader than another
  for (let i = host; i < start; i++) {
    const code = url.charCodeAt(i)
    // ? # \ @ and anything outside visible ASCII
    if (code === 63 || code === 35 || code === 92 || code === 64 || code <= 32 || code >= 127)
      return -1
  }
  return url.indexOf('/', offset) === start ? start : -1
}

/**
 * Makes the route that runs the one for the path everything else sees (ADR-197).
 *
 * Elysia's router does not parse `request.url`: it takes the path from the first `/` after a fixed
 * position (7 or 11, its `standardHostname` setting). That is the true path only when the scheme
 * and host end where the setting expects. So two things happen here:
 *
 * - The setting follows the listener. Plain HTTP uses 7, the first character of the host, which is
 *   right for every host. A listener with TLS uses 11, which is right for a host of three
 *   characters or more (`https://` is one character longer, and 7 would be inside it). Without a
 *   listener, `app.handle()` follows the scheme of each request the same way.
 * - The first hook of every request compares the router's start of path with the true one, and
 *   answers 400 before any routing when they differ or when the address has no scheme and host
 *   (no `Host` header, an empty one, or one the server does not accept).
 *
 * Call it right after the request context is installed, before any other `onRequest` hook.
 */
export function consistentTarget<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const elysia = app as unknown as Internals
  const securityHeaders = config.security.headers

  const onRequest = ({ request, set }: { request: Request; set: { headers: object } }) => {
    if (pathStart(request.url, offsetOf(elysia)) !== -1) return
    // refused before the hook that sets these on every other answer
    Object.assign(set.headers, securityHeaders)
    throw new BadRequestException('The request needs a valid Host header', {
      code: 'INVALID_HOST',
      description:
        'Send a Host header with the name of this server. Over TLS the name must have three characters or more.',
    })
  }
  app.onRequest(onRequest as never)
  markSync(app, 'request', onRequest)

  const expectTls = (tls: boolean): boolean => {
    if ((elysia.config.handler?.standardHostname ?? true) === tls) return false
    elysia.config.handler = { ...elysia.config.handler, standardHostname: tls }
    return true
  }

  // Elysia builds its request function when the app starts to listen, reading the setting then
  const listen = elysia.listen
  elysia.listen = function (this: unknown, options, callback) {
    expectTls(hasTls(options) || Boolean(elysia.config.serve?.tls))
    return listen.call(this, options, callback)
  }

  // `app.handle(request)` without a listener (tests): the setting follows the address of the
  // request. Elysia builds its request function on first use and keeps it as the app's own `fetch`;
  // when the scheme changes it is dropped, so the next use builds it for the new setting.
  const handle = elysia.handle
  elysia.handle = function (this: unknown, request) {
    if (!elysia.server && expectTls(request.url.startsWith(HTTPS))) {
      delete (elysia as { fetch?: unknown }).fetch
    }
    return handle.call(this, request)
  }
  return app
}
