import { type Treaty, treaty } from '@elysiajs/eden'
import type { Elysia } from 'elysia'
import { apiAddress, basePath, PASSED_ON, trustedProxies, visitorAddress } from './server'

/** The type `tmn client` writes: every route of the API, as it looks from a browser. */
export interface ApiTypes {
  // biome-ignore lint/suspicious/noExplicitAny: every API has its own routes
  '~Routes': Record<string, any>
}

/** The typed client `apiClient()` returns: one function per route, by its path and method. */
export type ApiClient<Api extends ApiTypes> = Treaty.Create<
  // biome-ignore lint/suspicious/noExplicitAny: only the routes are known here
  Elysia<any, any, any, any, Api['~Routes'], any, any>
>

/**
 * What a call answers with when it succeeds: the type of a prop or a piece of state.
 *
 * @example
 * type Books = ApiData<typeof api.books.get>
 */
// biome-ignore lint/suspicious/noExplicitAny: any call of the client
export type ApiData<Call extends (...args: any) => Promise<{ data: unknown }>> = NonNullable<
  Awaited<ReturnType<Call>>['data']
>

/** Headers in any shape a kit has them, or a request that carries them. */
export type RequestLike =
  | Request
  | Headers
  | Iterable<readonly [string, string]>
  | Readonly<Record<string, string | undefined>>
  | null
  | undefined

/** Headers as `fetch()` takes them. */
export type ExtraHeaders = Headers | Record<string, string> | [string, string][]

/** Options of `apiClient()`. */
export interface ApiClientOptions {
  /**
   * The page's own request, or its headers, while the server renders: the call is then made as the
   * person who opened the page (their cookie, `Authorization`, language and trace are sent on, and
   * their address when `trustProxy` says where it comes from; nothing else). Not used in the browser. A function is asked on every call, so one client
   * can serve all requests in a kit that knows the current one.
   */
  request?: RequestLike | (() => RequestLike | Promise<RequestLike>)
  /** Headers sent with every call, such as a bearer token the app keeps itself. */
  headers?: ExtraHeaders | (() => ExtraHeaders | undefined | Promise<ExtraHeaders | undefined>)
  /**
   * What the browser calls: the path of the `apiProxy()` route, or the API's full address when
   * there is no such route (the API then needs the site in its `cors` origins). Default `'/api'`.
   */
  base?: string
  /** The API's address as the site's server reaches it. Default: the `API_URL` environment variable. */
  url?: string
  /** The address used while `API_URL` is not set, except in production. Default `http://localhost:3000`. */
  devUrl?: string
  /**
   * How many proxies stand in front of the site and write `X-Forwarded-For`, as for `apiProxy()`:
   * while the server renders, the visitor's address is read from that header of the page's request
   * and sent to the API. Default: the `TRUST_PROXY` environment variable of the site's server, else
   * `false`: the header is the visitor's own word and is not sent on.
   */
  trustProxy?: boolean | number
  /** The `fetch` to use, such as the one a kit gives its loaders. Default: the global one. */
  fetch?: typeof fetch
}

/** Eden needs an absolute address to build paths on; `call` swaps it for the real one. */
const PLACEHOLDER = 'http://api.temenos'

const inBrowser = () => 'window' in globalThis

/** The headers of the page's request that go on to the API. */
function pageHeaders(source: RequestLike, proxies: () => number): Headers {
  const out = new Headers()
  if (!source) return out
  // by shape: a kit's request may be of another class than the global one
  const given = (
    'headers' in source && typeof source.headers === 'object' ? source.headers : source
  ) as Exclude<RequestLike, Request | null | undefined>
  const read =
    typeof (given as Headers).get === 'function'
      ? (name: string) => (given as Headers).get(name)
      : (() => {
          const entries =
            Symbol.iterator in given
              ? [...(given as Iterable<readonly [string, string]>)]
              : Object.entries(given as Record<string, string | undefined>)
          const all = new Map(entries.map(([name, value]) => [name.toLowerCase(), value]))
          return (name: string) => all.get(name)
        })()
  for (const name of PASSED_ON) {
    const value = read(name)
    if (value) out.set(name, value)
  }
  // the visitor's address, only as a trusted proxy wrote it: the header as sent is the visitor's word
  const forwarded = read('x-forwarded-for')
  const address = forwarded ? visitorAddress(forwarded, proxies()) : undefined
  if (address) out.set('x-forwarded-for', address)
  return out
}

/**
 * A typed client of a Temenos JS API for a site's pages, the same in the browser and on the server.
 * `Api` is the type `tmn client` writes. In the browser it calls the site's own `/api` route
 * (`apiProxy()`); while the server renders it calls the API directly, as the visitor.
 *
 * Each call answers `{ data, error }`, with the error codes the route documents. Wrap it in
 * `unwrap()` to get the data or a thrown `ApiError`, as loaders and TanStack Query expect. Dates
 * are the strings the API sent, so what the server rendered and what the browser reads are equal.
 *
 * @example
 * import { apiClient } from 'temenos/frontend'
 * import type { Api } from './api.gen'
 *
 * export const api = apiClient<Api>()
 *
 * const { data, error } = await api.books({ id: '42' }).get()
 */
export function apiClient<Api extends ApiTypes>(options: ApiClientOptions = {}): ApiClient<Api> {
  const base = options.base ?? '/api'
  const external = /^https?:\/\//.test(base)
  const browserBase = external
    ? apiAddress({ url: base }, 'apiClient({ base })')
    : basePath(base, 'apiClient()')

  const call = async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = String(input).slice(PLACEHOLDER.length)
    const own = typeof options.headers === 'function' ? await options.headers() : options.headers
    const send = options.fetch ?? fetch
    if (inBrowser()) {
      const headers = new Headers(own)
      new Headers(init.headers).forEach((value, name) => {
        headers.set(name, value)
      })
      return send(`${browserBase}${path}`, {
        ...(external && { credentials: 'include' as const }),
        ...init,
        headers,
      })
    }
    const page = typeof options.request === 'function' ? await options.request() : options.request
    const headers = pageHeaders(page, () => trustedProxies(options.trustProxy, 'apiClient()'))
    for (const more of [new Headers(own), new Headers(init.headers)]) {
      more.forEach((value, name) => {
        headers.set(name, value)
      })
    }
    return send(`${apiAddress(options, 'apiClient()')}${path}`, { ...init, headers })
  }
  return treaty(PLACEHOLDER, {
    fetcher: call as typeof fetch,
    // a string that looks like a date stays the string its type says it is
    parseDate: false,
  }) as unknown as ApiClient<Api>
}
