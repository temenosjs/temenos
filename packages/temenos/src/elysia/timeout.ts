import { Elysia } from 'elysia'
import { cancelRequest, inContext, type RequestContext, rootContext } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { REASON_PHRASES } from '../errors/http-status'
import { lastResortResponse } from './await-handlers'
import { sharedDeadlines, type Waiting } from './shared-deadlines'

export const DEFAULT_TIMEOUT_MS = 30_000

/**
 * The header a service call carries the time its caller has left in (milliseconds, ADR-123): the
 * callee's request deadline is no later, so work nobody waits for any more stops everywhere. Read
 * only on a call with a valid service token (`acceptBudget`).
 */
export const BUDGET_HEADER = 'x-timeout-ms'

interface State extends Waiting {
  /** The most time the caller gave this request (`x-timeout-ms`); no route option goes past it. */
  cap?: number
  timer: ReturnType<typeof setTimeout> | undefined
  requestId?: string
  context?: RequestContext
  /** The response headers every answer of this request carries (Elysia's `set.headers`). */
  headers?: Record<string, unknown> | undefined
  timedOut?: boolean
  onTimeout?: () => void
}

const states = new WeakMap<Request, State>()

/** Kept on the request's own context, so code inside the request can read its deadline. */
const STATE = Symbol('temenos.timeout')
type Bound = RequestContext & { [STATE]?: State }

/** The running requests that have the default deadline. One with a deadline of its own has a timer. */
const byDefault = sharedDeadlines()

/**
 * A test's fake clock (`jest.useFakeTimers()` puts `clock` on `setTimeout`). Each request then gets
 * a timer of its own: a shared one could belong to the real clock, or to an earlier test's.
 */
const fakeClock = () => 'clock' in setTimeout

/** The request was answered, or gets another deadline: nothing waits for the old one any more. */
function disarm(state: State): void {
  if (state.timer !== undefined) clearTimeout(state.timer)
  else byDefault.leave(state)
}

/**
 * When the current request must be answered (epoch ms), or `undefined` outside a request. A
 * `service()` call made inside it gets no more time than this (ADR-123).
 */
export function requestDeadline(context: RequestContext | undefined): number | undefined {
  const state = context && (rootContext(context) as Bound)[STATE]
  return state ? state.start + state.ms : undefined
}

/** Remembers the request id so the timeout response can carry it (the timer has no request context). */
export function noteRequestId(request: Request, requestId: string): void {
  const state = states.get(request)
  if (state) state.requestId = requestId
}

/**
 * Remembers the request's context so the timeout can mark it cancelled (its transactions then roll
 * back), and its response headers, so an answer made outside the request's own chain (the 408, the
 * last resort) carries the security headers, CORS headers and request id like every other answer.
 */
export function noteRequestContext(
  request: Request,
  context: RequestContext,
  headers?: Record<string, unknown>,
): void {
  const state = states.get(request)
  if (!state) return
  state.context = context
  state.headers = headers
  ;(rootContext(context) as Bound)[STATE] = state
}

/** Headers of the handler's own answer: they say nothing about an answer made in its place. */
const NOT_KEPT = new Set([
  'set-cookie',
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'etag',
  'last-modified',
  'cache-control',
])

/** The headers set for every answer of the request: security, CORS, request id, rate limit. */
function sharedHeaders(state: State): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(state.headers ?? {})) {
    if (typeof value === 'string' && !NOT_KEPT.has(name.toLowerCase())) out[name] = value
  }
  return out
}

/** Calls `fn` if the request is cut short by the timeout (used to log the 408). */
export function onRequestTimeout(request: Request, fn: () => void): void {
  const state = states.get(request)
  if (state) state.onTimeout = fn
}

/** True once the timeout answered this request (the handler may still be running). */
export function didTimeOut(request: Request): boolean {
  return states.get(request)?.timedOut === true
}

function arm(state: State): void {
  if (!state.fire) return // handler has not gone async yet; armed when it does
  disarm(state)
  if (state.ms === DEFAULT_TIMEOUT_MS && !fakeClock()) {
    state.timer = undefined
    byDefault.join(state)
    return
  }
  state.timer = setTimeout(state.fire, Math.max(0, state.ms - (Date.now() - state.start)))
}

/** Moves the deadline of a request that is already running (the `timeout` route option). */
export function setRequestTimeout(request: Request, ms: number): void {
  const state = states.get(request)
  if (!state) return
  state.ms = state.cap === undefined ? ms : Math.min(ms, state.cap)
  arm(state)
}

/**
 * Takes the time the calling service has left (`x-timeout-ms`) as this request's deadline when it
 * is less than the request has now. Called once the call's service token has passed its check:
 * only another service of the system may shorten a request, never a visitor (ADR-123).
 */
export function acceptBudget(request: Request): void {
  const budget = request.headers.get(BUDGET_HEADER)
  if (budget === null || !/^\d{1,9}$/.test(budget)) return
  const state = states.get(request)
  if (!state) return
  state.cap = Number(budget)
  if (state.cap >= state.ms) return
  state.ms = state.cap
  arm(state)
}

function timeoutResponse(state: State): Response {
  const { requestId, context } = state
  const written = 'The request took too long'
  const translated = context?.i18n?.translate('REQUEST_TIMEOUT', written, undefined)
  const headers = sharedHeaders(state)
  headers['content-type'] = 'application/json'
  headers['x-request-id'] = requestId ?? ''
  if (translated) {
    headers['content-language'] = translated.locale
    const varyName = Object.keys(headers).find((name) => name.toLowerCase() === 'vary') ?? 'vary'
    const vary = headers[varyName]
    headers[varyName] = vary ? `${vary}, Accept-Language` : 'Accept-Language'
  }
  return new Response(
    JSON.stringify({
      statusCode: 408,
      error: REASON_PHRASES[408],
      message: translated?.message ?? written,
      code: 'REQUEST_TIMEOUT',
      requestId,
    }),
    { status: 408, headers },
  )
}

/**
 * An error got past every handler of the request (a hook returned a stored promise that rejects,
 * say). Answered here, where the request is still known, so the answer has its headers and id.
 */
function failed(state: State, error: unknown): Response {
  const answer = () => lastResortResponse(error, sharedHeaders(state), state.requestId)
  return state.context ? inContext(state.context, answer) : answer()
}

/**
 * Answers 408 when a request runs past its deadline (30 s, or the route's `timeout`). The handler
 * itself cannot be cancelled and keeps running, but its database transactions no longer commit:
 * the one open rolls back when its callback ends, and a new one is refused (see `transaction()`).
 *
 * Uses Elysia's `wrap`, the only hook that surrounds the whole request. It is marked private in
 * Elysia, so a regression test guards it and a missing `wrap` fails loudly at startup.
 */
export const requestTimeout = new Elysia({ name: 'temenos:timeout' })
if (typeof requestTimeout.wrap !== 'function') {
  throw new TemenosConfigError(
    'This version of Elysia has no wrap(), which Temenos JS uses for route timeouts. Install a supported Elysia version (^1.4).',
  )
}
requestTimeout.wrap((handle, request) => {
  const run = handle as (...a: unknown[]) => unknown
  // Elysia's Bun and web-standard adapters pass the request alone; anything more is passed on as it
  // came, without a rest array for the usual single argument.
  return function (this: unknown, first: unknown) {
    const state: State = {
      start: Date.now(),
      ms: DEFAULT_TIMEOUT_MS,
      timer: undefined,
      fire: undefined,
    }
    states.set(request, state)
    // biome-ignore lint/complexity/noArguments: avoids an array on every request
    const result = arguments.length === 1 ? run(first) : run.apply(this, arguments as never)
    if (!(result instanceof Promise)) return result // finished synchronously: no timer needed
    return new Promise((resolve, reject) => {
      state.fire = () => {
        state.timedOut = true
        if (state.context) cancelRequest(state.context)
        state.onTimeout?.()
        resolve(timeoutResponse(state))
      }
      arm(state)
      result.then(
        (response) => {
          disarm(state)
          resolve(response)
        },
        (error) => {
          disarm(state)
          // before the request had a context nothing is known about it: the server's own last resort
          if (state.context) resolve(failed(state, error))
          else reject(error)
        },
      )
    })
  } as never
})
