import { Elysia } from 'elysia'
import { cancelRequest, type RequestContext, rootContext } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { REASON_PHRASES } from '../errors/http-status'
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

/** Remembers the request's context so the timeout can mark it cancelled (its transactions then roll back). */
export function noteRequestContext(request: Request, context: RequestContext): void {
  const state = states.get(request)
  if (!state) return
  state.context = context
  ;(rootContext(context) as Bound)[STATE] = state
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

function timeoutResponse(requestId: string | undefined, context?: RequestContext): Response {
  const written = 'The request took too long'
  const translated = context?.i18n?.translate('REQUEST_TIMEOUT', written, undefined)
  return new Response(
    JSON.stringify({
      statusCode: 408,
      error: REASON_PHRASES[408],
      message: translated?.message ?? written,
      code: 'REQUEST_TIMEOUT',
      requestId,
    }),
    {
      status: 408,
      headers: {
        'content-type': 'application/json',
        'x-request-id': requestId ?? '',
        ...(translated && { 'content-language': translated.locale, vary: 'Accept-Language' }),
      },
    },
  )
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
        resolve(timeoutResponse(state.requestId, state.context))
      }
      arm(state)
      result.then(
        (response) => {
          disarm(state)
          resolve(response)
        },
        (error) => {
          disarm(state)
          reject(error)
        },
      )
    })
  } as never
})
