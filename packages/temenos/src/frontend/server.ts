/** What both halves of `temenos/frontend` know about running on a kit's server. */

/** The parts of a page's request that say whose it is and which trace it belongs to. */
export const PASSED_ON = [
  'cookie',
  'authorization',
  'accept-language',
  'user-agent',
  'x-request-id',
  'traceparent',
  'tracestate',
] as const

const DEV_URL = 'http://localhost:3000'

/** Headers that say where a request came from. A visitor can write them, so they are never passed on as sent. */
export const ADDRESS_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded'] as const

/** An IPv4 or IPv6 address, loosely: enough to keep anything else out of a header. */
const ADDRESS = /^[0-9a-fA-F:.]{2,45}$/

/**
 * How many proxies in front of the site are trusted to write `X-Forwarded-For`: the option, else the
 * `TRUST_PROXY` environment variable of the site's server (`true`, `false` or a number), else none.
 */
export function trustedProxies(option: boolean | number | undefined, caller: string): number {
  const raw = option ?? environment().TRUST_PROXY
  if (raw === undefined || raw === '' || raw === false || raw === 'false') return 0
  if (raw === true || raw === 'true') return 1
  const count = Number(raw)
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(
      `${caller}: trustProxy (or TRUST_PROXY) must be true, false or the number of proxies in front of the site, not '${String(raw)}'.`,
    )
  }
  return count
}

/**
 * The visitor's address, read from `X-Forwarded-For` as the trusted proxies wrote it: with one proxy
 * the last entry, with two the one before it. `undefined` when no proxy is trusted, since the header
 * is then the visitor's own word, or when what is there is not an address.
 */
export function visitorAddress(
  forwarded: string | null | undefined,
  proxies: number,
): string | undefined {
  if (proxies <= 0 || !forwarded) return undefined
  const hops = forwarded.split(',').map((hop) => hop.trim())
  return cleanAddress(hops[hops.length - proxies])
}

/** `address` when it is one, else `undefined`. */
export function cleanAddress(address: string | null | undefined): string | undefined {
  const text = address?.trim()
  return text && ADDRESS.test(text) ? text : undefined
}

/** The environment, also where there is no `process` (a browser, some edge runtimes). */
function environment(): Record<string, string | undefined> {
  return (
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}
  )
}

/**
 * The API's address on the server: `url`, else `API_URL`, else (never in production) `devUrl`.
 * Read on each call: some hosts set the environment per request.
 */
export function apiAddress(
  options: { url?: string | undefined; devUrl?: string | undefined },
  caller: string,
): string {
  const env = environment()
  const address =
    options.url ||
    env.API_URL ||
    (env.NODE_ENV === 'production' ? undefined : (options.devUrl ?? DEV_URL))
  if (!address) {
    throw new Error(
      `${caller}: the address of the API is not known. Set API_URL on the server that runs the site (such as http://api:3000), or pass { url }.`,
    )
  }
  let parsed: URL
  try {
    parsed = new URL(address)
  } catch {
    throw new Error(
      `${caller}: '${address}' is not an address. Use the scheme, host and port, such as http://api:3000.`,
    )
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${caller}: '${address}' must start with http:// or https://.`)
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

/** A path on the site such as `/api`, without a slash at the end. */
export function basePath(base: string, caller: string): string {
  const path = base.replace(/\/+$/, '')
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`${caller}: base '${base}' must be a path on the site, such as '/api'.`)
  }
  return path
}

/** Is `path` the prefix itself or below it? `/api` covers `/api` and `/api/books`, not `/apis`. */
export function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

/** The standard error body, for a call the API never answered. */
export function unreachable(requestId: string | null | undefined) {
  return {
    statusCode: 502,
    error: 'Bad Gateway',
    message: 'The API could not be reached',
    code: 'API_UNREACHABLE',
    requestId: requestId ?? '',
  }
}
