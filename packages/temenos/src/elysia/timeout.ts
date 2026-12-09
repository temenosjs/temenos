import { Elysia } from 'elysia'
import { TemenosConfigError } from '../errors/config-error'
import { REASON_PHRASES } from '../errors/http-status'

export const DEFAULT_TIMEOUT_MS = 30_000

interface State {
  start: number
  ms: number
  timer: ReturnType<typeof setTimeout> | undefined
  fire: (() => void) | undefined
  requestId?: string
  timedOut?: boolean
  onTimeout?: () => void
}

const states = new WeakMap<Request, State>()

/** Remembers the request id so the timeout response can carry it (the timer has no request context). */
export function noteRequestId(request: Request, requestId: string): void {
  const state = states.get(request)
  if (state) state.requestId = requestId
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
  clearTimeout(state.timer)
  state.timer = setTimeout(state.fire, Math.max(0, state.ms - (Date.now() - state.start)))
}

/** Moves the deadline of a request that is already running (the `timeout` route option). */
export function setRequestTimeout(request: Request, ms: number): void {
  const state = states.get(request)
  if (!state) return
  state.ms = ms
  arm(state)
}

function timeoutResponse(requestId: string | undefined): Response {
  return new Response(
    JSON.stringify({
      statusCode: 408,
      error: REASON_PHRASES[408],
      message: 'The request took too long',
      code: 'REQUEST_TIMEOUT',
      requestId,
    }),
    {
      status: 408,
      headers: { 'content-type': 'application/json', 'x-request-id': requestId ?? '' },
    },
  )
}

/**
 * Answers 408 when a request runs past its deadline (30 s, or the route's `timeout`). The handler
 * itself cannot be cancelled and keeps running; only the response is cut short.
 *
 * Uses Elysia's `wrap`, the only hook that surrounds the whole request. It is marked private in
 * Elysia, so a regression test guards it and a missing `wrap` fails loudly at startup.
 */
export const requestTimeout = new Elysia({ name: 'temenos:timeout' })
if (typeof requestTimeout.wrap !== 'function') {
  throw new TemenosConfigError(
    'This version of Elysia has no wrap(), which Temenos uses for route timeouts. Install a supported Elysia version (^1.4).',
  )
}
requestTimeout.wrap((handle, request) => {
  return ((...args: unknown[]) => {
    const state: State = {
      start: Date.now(),
      ms: DEFAULT_TIMEOUT_MS,
      timer: undefined,
      fire: undefined,
    }
    states.set(request, state)
    const result = (handle as (...a: unknown[]) => unknown)(...args)
    if (!(result instanceof Promise)) return result // finished synchronously: no timer needed
    return new Promise((resolve, reject) => {
      state.fire = () => {
        state.timedOut = true
        state.onTimeout?.()
        resolve(timeoutResponse(state.requestId))
      }
      arm(state)
      result.then(
        (response) => {
          clearTimeout(state.timer)
          resolve(response)
        },
        (error) => {
          clearTimeout(state.timer)
          reject(error)
        },
      )
    })
  }) as never
})
