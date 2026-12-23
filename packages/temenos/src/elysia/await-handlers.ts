import type { AnyElysia } from 'elysia'
import type { AppConfig } from '../app/config'
import { getContext, inContext, type RequestContext } from '../context'
import { HttpException } from '../errors/http-exception'
import { REASON_PHRASES } from '../errors/http-status'
import { reportError } from '../errors/report'

/**
 * How Elysia 1.4 decides to `await` a route handler that is not an `async` function: it looks at
 * the handler's source for `return f(` or `=> f(`, `async` or `await`. A handler it misses, such as
 * `({ query }) => (query.all ? service.all() : service.mine())`, is not awaited: when its promise
 * rejects, no error handler runs and the client gets the server's bare `500`, without the standard
 * body, the security headers, a log line or a report (ADR-197).
 */
const AWAITED = /(?:return|=>)\s?\S+\(|a(?:sync|wait)/
const NOT_AWAITED = /=>\s?response\.clone\(/

/** Functions Elysia awaits whatever their source says. */
const ASYNC = new Set(['AsyncFunction', 'AsyncGeneratorFunction', 'GeneratorFunction'])

const sourceOf = (handler: (...args: never[]) => unknown): string =>
  Function.prototype.toString.call(handler)

/** The body of a function's source: what follows its parameter list. */
function bodyOf(source: string): string {
  const arrow = source.indexOf('=>')
  if (arrow !== -1) return source.slice(arrow + 2)
  const brace = source.indexOf('{', source.indexOf(')'))
  return brace === -1 ? source : source.slice(brace)
}

/**
 * `handler`, or a stand-in Elysia awaits. Only for a handler that may return a promise and that
 * Elysia would not await: one that calls or builds something outside the forms above, or whose
 * source cannot be read (a bound function). A handler that only returns a value written in place
 * (`() => 'pong'`) stays as it is, so it keeps its synchronous path.
 */
function awaited(handler: unknown): unknown {
  if (typeof handler !== 'function') return handler
  if (STREAMS.has(handler.constructor.name)) return reportingStream(handler as never)
  if (ASYNC.has(handler.constructor.name)) return handler
  const source = sourceOf(handler as never)
  if (AWAITED.test(source) && !NOT_AWAITED.test(source)) return handler
  if (!/[(`]|\bnew\b/.test(bodyOf(source)) && !source.includes('[native code]')) return handler
  return standInFor(handler, source)
}

const standIns = new WeakSet<object>()

const STREAMS = new Set(['AsyncGeneratorFunction', 'GeneratorFunction'])

/** An error of a stream that has begun: the answer is on its way, so it can only be recorded. */
function streamFailed(context: RequestContext | undefined, error: unknown): void {
  const report = () => reportError(error, 500)
  try {
    if (context) inContext(context, report)
    else report()
  } catch {}
}

/**
 * A generator handler (a stream, Server-Sent Events) whose errors are recorded like any other
 * error of a request: through the app's logger, which removes secrets, and to the error tracker.
 * An error before the first value still goes to the error handler, which answers it. After that the
 * answer has begun: the error is recorded and the stream ends there, instead of the error being
 * printed as it is by the server.
 */
function reportingStream(handler: (...args: never[]) => unknown): unknown {
  const original = handler as (this: unknown, ...args: unknown[]) => Iterator<unknown>
  const source = sourceOf(handler)
  const standIn =
    handler.constructor.name === 'AsyncGeneratorFunction'
      ? async function* (this: unknown, ...args: unknown[]) {
          const context = getContext()
          const values = original.apply(this, args) as unknown as AsyncIterator<unknown>
          let begun = false
          let over = false
          try {
            while (true) {
              let step: IteratorResult<unknown>
              try {
                step = await values.next()
              } catch (error) {
                over = true
                if (!begun) throw error
                return streamFailed(context, error)
              }
              if (step.done) {
                over = true
                return step.value
              }
              begun = true
              yield step.value
            }
          } finally {
            // the client left: the handler's own `finally` blocks run
            if (!over) await values.return?.()
          }
        }
      : function* (this: unknown, ...args: unknown[]) {
          const context = getContext()
          const values = original.apply(this, args)
          let begun = false
          let over = false
          try {
            while (true) {
              let step: IteratorResult<unknown>
              try {
                step = values.next()
              } catch (error) {
                over = true
                if (!begun) throw error
                return streamFailed(context, error)
              }
              if (step.done) {
                over = true
                return step.value
              }
              begun = true
              yield step.value
            }
          } finally {
            if (!over) values.return?.()
          }
        }
  standIn.toString = () => source
  standIns.add(standIn)
  return standIn
}

/**
 * A function that calls `fn` and that Elysia awaits. Elysia reads the source of a handler or hook
 * to learn which parts of the request it uses, and whether to await it: the stand-in shows the same
 * source, with the word Elysia looks for.
 */
function standInFor(fn: unknown, source: string): (...args: unknown[]) => unknown {
  const original = fn as (this: unknown, ...args: unknown[]) => unknown
  const standIn = function (this: unknown, ...args: unknown[]) {
    return original.apply(this, args)
  }
  standIn.toString = () => `${source}\n/* await */`
  standIns.add(standIn)
  return standIn
}

/** Something in the source that can make a promise: a call, a tagged template, `new`. */
const CALLS = /[(`]|\bnew\b/

/** A hook as Elysia keeps it. It reads `isAsync` first and looks at the source only when it is not set. */
type Container = { fn?: unknown; isAsync?: boolean }

/** `return` followed by something that is not a value written in place (an object, a text, a number). */
const RETURNS_A_RESULT =
  /\breturn[ \t]+(?!void\b|true\b|false\b|null\b|undefined\b|new Response\b)[^\s;}{'"`\d[]/

/**
 * True for a hook that may return a promise which Elysia would not await. Elysia decides for hooks
 * as it does for handlers, from the source; the result of a hook it does not await is dropped, so a
 * check that rejects would let the request go on.
 *
 * A hook that cannot return a promise keeps its synchronous path: one that calls nothing, or whose
 * block body returns nothing or only values written in place.
 */
function returnsUnawaitedPromise(fn: unknown): boolean {
  if (typeof fn !== 'function') return false
  if (ASYNC.has(fn.constructor.name) || standIns.has(fn)) return false
  const source = sourceOf(fn as never)
  if (AWAITED.test(source) && !NOT_AWAITED.test(source)) return false
  if (source.includes('[native code]')) return true
  const body = bodyOf(source).trimStart()
  if (!CALLS.test(body)) return false
  if (source.includes('=>') && !body.startsWith('{')) {
    // an arrow with an expression body returns what it calls, unless it is `void f()` or an object
    // written in place that calls nothing: `() => ({ shelf: 1 })`
    if (/^void\b/.test(body)) return false
    return body.startsWith('({') ? CALLS.test(body.slice(1)) : true
  }
  return RETURNS_A_RESULT.test(body)
}

/**
 * Makes Elysia await the hook, unless something has already decided for it (`markSync`). Elysia asks
 * the hook's `isAsync` in some places and reads the function's source in others, so both say it.
 */
function decide(hook: unknown): unknown {
  if (typeof hook === 'function') {
    if (!returnsUnawaitedPromise(hook)) return hook
    return { fn: standInFor(hook, sourceOf(hook as never)), isAsync: true }
  }
  if (hook && typeof hook === 'object' && 'fn' in hook) {
    const container = hook as Container
    if (container.isAsync !== undefined || !returnsUnawaitedPromise(container.fn)) return hook
    container.fn = standInFor(container.fn, sourceOf(container.fn as never))
    container.isAsync = true
  }
  return hook
}

const decideAll = (hooks: unknown): unknown =>
  Array.isArray(hooks) ? hooks.map(decide) : decide(hooks)

/** The hooks of a route (or of an app) that run for a request. */
const HOOKS = [
  'request',
  'parse',
  'transform',
  'derive',
  'resolve',
  'beforeHandle',
  'afterHandle',
  'mapResponse',
  'afterResponse',
  'error',
] as const

/** The hooks an app has itself: marked in place, they are shared by its routes. */
function decideEvents(app: unknown): void {
  const events = (app as { event?: Record<string, unknown> }).event
  if (!events) return
  for (const name of HOOKS) if (events[name]) decideAll(events[name])
}

/** A route's own hooks, with those that need it marked. The caller's object is left as it is. */
function decideLocal(hooks: unknown): unknown {
  if (!hooks || typeof hooks !== 'object') return hooks
  let copy: Record<string, unknown> | undefined
  for (const name of HOOKS) {
    const given = (hooks as Record<string, unknown>)[name]
    if (!given) continue
    const decided = decideAll(given)
    if (decided === given) continue
    copy ??= { ...(hooks as Record<string, unknown>) }
    copy[name] = decided
  }
  return copy ?? hooks
}

type Adds = {
  add: (
    method: string,
    path: string,
    handler: unknown,
    hooks?: unknown,
    ...rest: unknown[]
  ) => unknown
  on: (...args: unknown[]) => unknown
  use: (...args: unknown[]) => unknown
}

/**
 * Makes every route of the app, also those of modules and plugins mounted on it, a route whose
 * handler and hooks are awaited when they can return a promise. Part of `createApp()`.
 */
export function awaitHandlers<const App extends AnyElysia>(app: App): App {
  const target = app as unknown as Adds
  const { add, on, use } = target
  target.add = function (this: unknown, method, path, handler, hooks, ...rest) {
    decideEvents(this)
    return add.call(this, method, path, awaited(handler), decideLocal(hooks), ...rest)
  }
  // hooks added after the last route still run for every request (`onRequest`, `onError`)
  target.on = function (this: unknown, ...args) {
    const result = on.apply(this, args)
    decideEvents(this)
    return result
  }
  target.use = function (this: unknown, ...args) {
    const result = use.apply(this, args)
    decideEvents(this)
    return result
  }
  return app
}

/**
 * The last resort: what the server answers when an error still reaches it past every handler (a
 * handler that returns a stored promise that rejects, say). The standard error body and the app's
 * security headers instead of the server's own page, which in development shows the error itself.
 */
export function lastResort<const App extends AnyElysia>(app: App, config: AppConfig): App {
  const elysia = app as unknown as { config: { serve?: Record<string, unknown> } }
  elysia.config.serve ??= {}
  if (elysia.config.serve.error !== undefined) return app
  elysia.config.serve.error = (error: unknown) =>
    lastResortResponse(error, config.security.headers, getContext()?.requestId)
  return app
}

/**
 * The answer of the last resort: the standard error body for `error`, with `headers` (the security
 * and CORS headers of the request when they are known) and the request id.
 */
export function lastResortResponse(
  error: unknown,
  headers: Record<string, string>,
  requestId: string | undefined,
): Response {
  const known = error instanceof HttpException && error.status < 500 ? error : undefined
  const status = known?.status ?? 500
  if (!known) reportError(error, 500)
  return Response.json(
    {
      statusCode: status,
      error: REASON_PHRASES[status] ?? 'Error',
      message: known?.message ?? 'Internal server error',
      code: known?.code ?? 'INTERNAL_SERVER_ERROR',
      ...(requestId !== undefined && { requestId }),
    },
    {
      status,
      headers: { ...headers, ...(requestId !== undefined && { 'x-request-id': requestId }) },
    },
  )
}
