import { Elysia } from 'elysia'
import { defaultCode, HttpException } from '../errors/http-exception'
import { REASON_PHRASES } from '../errors/http-status'
import { reportError } from '../errors/report'
import { errorResponse } from './error-response'

type Set = { status?: number | string; headers: Record<string, unknown> }

const isDevelopment = () => process.env.NODE_ENV === 'development'

/** Elysia's own error codes mapped to the Temenos error shape. */
const ELYSIA_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  NOT_FOUND: { status: 404, code: 'NOT_FOUND', message: 'Not Found' },
  PARSE: { status: 400, code: 'BAD_REQUEST', message: 'The request body could not be read' },
  INVALID_COOKIE_SIGNATURE: {
    status: 400,
    code: 'BAD_REQUEST',
    message: 'Invalid cookie signature',
  },
  INVALID_FILE_TYPE: { status: 400, code: 'BAD_REQUEST', message: 'Invalid file type' },
}

function internalError(error: unknown, set: Set): Response {
  reportError(error, 500)
  const extra = isDevelopment() && error instanceof Error ? { stack: error.stack } : {}
  return errorResponse(
    500,
    { message: 'Internal server error', code: 'INTERNAL_SERVER_ERROR', ...extra },
    set,
  )
}

/**
 * Global error handler of `createApp()`: turns thrown `HttpException`s, Elysia's own errors and
 * anything unexpected into the standard error body. Unexpected errors answer a generic 500 (the
 * stack is added only when `NODE_ENV` is `development`) and are reported with the request id.
 * Must be installed after the validation handler, which claims validation errors first.
 */
export const errorHandler = new Elysia({ name: 'temenos:errors' }).onError(
  { as: 'global' },
  ({ code, error, set }) => {
    if (error instanceof HttpException) {
      if (error.status >= 500) reportError(error, error.status)
      return errorResponse(
        error.status,
        {
          message: error.message,
          code: error.code,
          ...(error.description !== undefined && { description: error.description }),
          ...(error.details !== undefined && { details: error.details }),
        },
        set as Set,
      )
    }

    const known = typeof code === 'string' ? ELYSIA_ERRORS[code] : undefined
    if (known) {
      return errorResponse(known.status, { message: known.message, code: known.code }, set as Set)
    }

    // `throw status(418, 'text')`: Elysia reports the numeric status as the code
    if (typeof code === 'number' && code >= 400 && code <= 599) {
      const { response } = error as unknown as { response?: unknown }
      const text = typeof response === 'string' ? response : undefined
      return errorResponse(
        code,
        {
          message: text ?? REASON_PHRASES[code] ?? 'Error',
          code: defaultCode(code),
          ...(response !== undefined && typeof response !== 'string' && { details: response }),
        },
        set as Set,
      )
    }

    return internalError(error, set as Set)
  },
)
