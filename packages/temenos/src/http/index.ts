import { getContext } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { logger } from '../logger'
import { injectTrace, traced } from '../tracing'
import type { CircuitBreaker } from './breaker'
import { HttpError } from './error'

export {
  type CircuitBreaker,
  type CircuitBreakerOptions,
  CircuitOpenError,
  type CircuitState,
  circuitBreaker,
} from './breaker'
export { HttpError, type HttpErrorReason } from './error'

/** How a failed call is retried. */
export interface HttpRetry {
  /** Total tries, the first included. Default 3. */
  attempts?: number
  /** Wait before the first retry; it doubles each time, with jitter. Default `'200ms'`. */
  delay?: Duration
  /** The longest wait between tries, a `Retry-After` header included. Default `'5s'`. */
  maxDelay?: Duration
}

/** Options of one `http` call, and the defaults of `http.create()`. */
export interface HttpOptions {
  /** Added to the address as a query string. `undefined` values are left out. */
  query?: Record<string, string | number | boolean | undefined>
  headers?: Record<string, string>
  /** A JSON body; sets `content-type`. */
  json?: unknown
  /** Any other body (text, form data, bytes). Not with `json`. */
  body?: RequestInit['body']
  /** How long one try may take. Default `'10s'`. */
  timeout?: Duration
  /**
   * Retries. Default: `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` retry on a network failure, a
   * timeout, `408`, `429`, `502`, `503` and `504`; `POST` and `PATCH` retry only with an
   * `idempotencyKey` or an explicit `retry`. `false` never retries.
   */
  retry?: false | HttpRetry
  /** Sent as `Idempotency-Key` and makes a `POST`/`PATCH` safe to retry. */
  idempotencyKey?: string
  /** Throw `HttpError` for a non-2xx answer. Default `true`. */
  throwOnError?: boolean
  /** A circuit breaker from `circuitBreaker()` to run the call under (shared by several calls). */
  breaker?: CircuitBreaker<never[], unknown>
}

/** Options of `http.create()`. */
export interface HttpClientOptions extends HttpOptions {
  /** Put before every address that does not start with `http://` or `https://`. */
  baseUrl?: string
}

/** The answer to an `http` call. The body is read once and kept, so every reader works. */
export interface HttpResponse {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  /** The address without its query string. */
  readonly url: string
  json<T = unknown>(): T
  text(): string
  bytes(): Uint8Array
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'])
const RETRY_STATUS = new Set([408, 429, 502, 503, 504])
const BODY_LIMIT_IN_ERROR = 4096

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** `Retry-After` as milliseconds: seconds or an HTTP date. */
function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now())
}

function address(base: string | undefined, url: string, query: HttpOptions['query']): URL {
  const absolute = /^https?:\/\//i.test(url)
  if (!absolute && !base) {
    throw new TemenosConfigError(
      `http: '${url}' is not an absolute address. Use 'https://...', or make a client with http.create({ baseUrl }).`,
    )
  }
  const target = absolute
    ? new URL(url)
    : new URL(url.replace(/^\//, ''), `${base?.replace(/\/*$/, '')}/`)
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) target.searchParams.set(key, String(value))
  }
  return target
}

const merge = (a: HttpOptions, b: HttpOptions): HttpOptions => ({
  ...a,
  ...b,
  headers: { ...a.headers, ...b.headers },
  query: { ...a.query, ...b.query },
})

/**
 * One call with retries. `errorBodyLimit` caps the body kept in an `HttpError` (`service()` keeps
 * all of it, to hand the callee's error body to its typed client).
 */
export async function send(
  method: string,
  url: string,
  options: HttpOptions,
  base?: string,
  errorBodyLimit = BODY_LIMIT_IN_ERROR,
  fetcher: typeof fetch = globalThis.fetch,
  /** Epoch ms after which no try starts and none runs on: the caller's request deadline (ADR-123). */
  deadline?: number,
  /** Header that tells the callee how much time is left (sent only with a `deadline`). */
  budgetHeader?: string,
): Promise<HttpResponse> {
  if (options.json !== undefined && options.body !== undefined) {
    throw new TemenosConfigError('http: pass json or body, not both.')
  }
  const target = address(base, url, options.query)
  const shown = `${target.origin}${target.pathname}`
  const timeout = toMilliseconds(options.timeout ?? '10s', 'http timeout')
  const retry = options.retry === false ? false : (options.retry ?? {})
  const explicit = typeof options.retry === 'object'
  const mayRetry =
    retry !== false && (IDEMPOTENT.has(method) || options.idempotencyKey !== undefined || explicit)
  const attempts = mayRetry && retry ? Math.max(1, retry.attempts ?? 3) : 1
  const baseDelay = toMilliseconds((retry && retry.delay) || '200ms', 'http retry delay')
  const maxDelay = toMilliseconds((retry && retry.maxDelay) || '5s', 'http retry maxDelay')

  const headers = new Headers(options.headers)
  const requestId = getContext()?.requestId
  if (requestId && !headers.has('x-request-id')) headers.set('x-request-id', requestId)
  if (options.idempotencyKey !== undefined) headers.set('idempotency-key', options.idempotencyKey)
  let body: RequestInit['body'] | undefined = options.body
  if (options.json !== undefined) {
    body = JSON.stringify(options.json)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  }

  for (let attempt = 1; ; attempt++) {
    let failure: HttpError | undefined
    let retryable = true
    let wait = 0
    let response: Response | undefined
    let bytes = new Uint8Array()
    const left = deadline === undefined ? Number.POSITIVE_INFINITY : deadline - Date.now()
    if (left <= 0) {
      // the request this call is for has run out of time: nobody waits for the answer
      throw new HttpError({
        reason: 'timeout',
        method,
        url: shown,
        cause: new Error('no time left before the request deadline'),
      })
    }
    const limit = Math.min(timeout, left)
    try {
      // one span per try, so a retry shows up as its own step; the trace continues in the callee
      response = await traced(
        `HTTP ${method}`,
        {
          kind: 'client',
          attributes: {
            'http.request.method': method,
            'url.full': shown,
            'server.address': target.hostname,
          },
        },
        async (span) => {
          const sent = new Headers(headers)
          injectTrace(sent)
          if (budgetHeader && Number.isFinite(left))
            sent.set(budgetHeader, String(Math.floor(left)))
          const answer = await fetcher(target, {
            method,
            headers: sent,
            ...(body !== undefined && { body }),
            signal: AbortSignal.timeout(limit),
            redirect: 'follow',
          })
          bytes = new Uint8Array(await answer.arrayBuffer())
          span.setAttribute('http.response.status_code', answer.status)
          if (answer.status >= 400) span.recordError(new Error(`HTTP ${answer.status}`))
          return answer
        },
      )
    } catch (cause) {
      const timedOut =
        cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
      response = undefined
      failure = new HttpError({
        reason: timedOut ? 'timeout' : 'network',
        method,
        url: shown,
        cause,
      })
    }
    if (response) {
      const answer = response
      if (answer.ok || options.throwOnError === false) {
        return {
          status: answer.status,
          ok: answer.ok,
          headers: answer.headers,
          url: shown,
          bytes: () => bytes,
          text: () => new TextDecoder().decode(bytes),
          json: <T>() => JSON.parse(new TextDecoder().decode(bytes)) as T,
        }
      }
      failure = new HttpError({
        reason: 'status',
        method,
        url: shown,
        status: answer.status,
        headers: answer.headers,
        body: new TextDecoder().decode(bytes.slice(0, errorBodyLimit)),
      })
      retryable = RETRY_STATUS.has(answer.status)
      wait = retryAfterMs(answer.headers) ?? 0
    }
    if (!failure) throw new Error('http: a try ended with no result')
    if (!retryable || attempt >= attempts) throw failure
    const backoff = Math.min(maxDelay, baseDelay * 2 ** (attempt - 1)) * (0.5 + Math.random() / 2)
    const pause = Math.min(maxDelay, Math.max(backoff, wait))
    // no retry that could only start after the deadline
    if (deadline !== undefined && Date.now() + pause >= deadline) throw failure
    logger.warn('http call failed, retrying', {
      method,
      url: shown,
      attempt,
      of: attempts,
      ...(failure.status !== undefined && { status: failure.status }),
      reason: failure.reason,
      waitMs: Math.round(pause),
    })
    await sleep(pause)
  }
}

/** What `http` is, and what `http.create()` returns: the same calls with their own defaults. */
export interface HttpClient {
  get(url: string, options?: HttpOptions): Promise<HttpResponse>
  post(url: string, options?: HttpOptions): Promise<HttpResponse>
  put(url: string, options?: HttpOptions): Promise<HttpResponse>
  patch(url: string, options?: HttpOptions): Promise<HttpResponse>
  delete(url: string, options?: HttpOptions): Promise<HttpResponse>
  head(url: string, options?: HttpOptions): Promise<HttpResponse>
  /** A client with defaults: `http.create({ baseUrl: 'https://api.example.com', headers: { ... } })`. */
  create(more: HttpClientOptions): HttpClient
}

function client(defaults: HttpClientOptions): HttpClient {
  const { baseUrl, ...rest } = defaults
  const call = (method: Method | 'HEAD', url: string, options: HttpOptions = {}) => {
    const merged = merge(rest, options)
    const run = () => send(method, url, merged, baseUrl)
    const breaker = merged.breaker
    return breaker ? breaker.guard(run) : run()
  }
  return {
    get: (url: string, options?: HttpOptions) => call('GET', url, options),
    post: (url: string, options?: HttpOptions) => call('POST', url, options),
    put: (url: string, options?: HttpOptions) => call('PUT', url, options),
    patch: (url: string, options?: HttpOptions) => call('PATCH', url, options),
    delete: (url: string, options?: HttpOptions) => call('DELETE', url, options),
    head: (url: string, options?: HttpOptions) => call('HEAD', url, options),
    create: (more: HttpClientOptions) => {
      const own = more.baseUrl ?? baseUrl
      return client({ ...merge(rest, more), ...(own !== undefined && { baseUrl: own }) })
    },
  }
}

/**
 * Calls other services over HTTP with a timeout, retries and the request id forwarded as
 * `x-request-id`. A non-2xx answer (after retries) throws `HttpError`.
 *
 * @example
 * import { http } from 'temenos'
 *
 * const gateway = http.create({ baseUrl: 'https://pay.example.com', headers: { authorization: `Bearer ${key}` } })
 * const receipt = (await gateway.post('/charges', { json: { memberId, amount }, idempotencyKey })).json()
 */
export const http: HttpClient = client({})
