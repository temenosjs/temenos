import type { AnyElysia } from 'elysia'
import type { AppConfig } from '../app/config'
import { getContext } from '../context'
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
  if (ASYNC.has(handler.constructor.name)) return handler
  const source = sourceOf(handler as never)
  if (AWAITED.test(source) && !NOT_AWAITED.test(source)) return handler
  if (!/[(`]|\bnew\b/.test(bodyOf(source)) && !source.includes('[native code]')) return handler
  const original = handler as (this: unknown, ...args: unknown[]) => unknown
  const standIn = function (this: unknown, ...args: unknown[]) {
    return original.apply(this, args)
  }
  // Elysia reads the source of a handler to learn which parts of the request it uses, and whether
  // to await it: the same source, with the word it looks for
  standIn.toString = () => `${source}\n/* await */`
  return standIn
}

type Adds = { add: (method: string, path: string, handler: unknown, ...rest: unknown[]) => unknown }

/**
 * Makes every route of the app, also those of modules and plugins mounted on it, a route whose
 * handler is awaited when it can return a promise. Part of `createApp()`.
 */
export function awaitHandlers<const App extends AnyElysia>(app: App): App {
  const target = app as unknown as Adds
  const add = target.add
  target.add = function (this: unknown, method, path, handler, ...rest) {
    return add.call(this, method, path, awaited(handler), ...rest)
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
  elysia.config.serve.error = (error: unknown) => {
    const known = error instanceof HttpException && error.status < 500 ? error : undefined
    const status = known?.status ?? 500
    if (!known) reportError(error, 500)
    const requestId = getContext()?.requestId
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
        headers: {
          ...config.security.headers,
          ...(requestId !== undefined && { 'x-request-id': requestId }),
        },
      },
    )
  }
  return app
}
