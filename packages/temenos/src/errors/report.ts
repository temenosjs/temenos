import { getContext } from '../context'

/**
 * Records an unexpected error with the request id. The logger task replaces this with the app
 * logger and the error tracker contract; until then it writes one JSON line to stderr.
 */
export function reportError(error: unknown, status: number): void {
  const err = error instanceof Error ? error : new Error(String(error))
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'request failed',
      status,
      requestId: getContext()?.requestId,
      err: { name: err.name, message: err.message, stack: err.stack, cause: err.cause },
    }),
  )
}
