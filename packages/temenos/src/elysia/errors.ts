import { Elysia } from 'elysia'
import { databaseTimeout } from '../database/metrics'
import { violationResponse } from '../errors/database'
import { defaultCode, HttpException } from '../errors/http-exception'
import { REASON_PHRASES } from '../errors/http-status'
import { reportError } from '../errors/report'
import { logger } from '../logger'
import { Database, type DatabaseViolation } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'
import { serviceErrorOf } from '../services/registry'
import { constraintError } from './constraints'
import { errorResponse } from './error-response'
import { countNotFound } from './rate-limit'
import { webhookState } from './webhook-state'

type Set = { status?: number | string; headers: Record<string, unknown> }

const isDevelopment = () => process.env.NODE_ENV === 'development'

/** Elysia's own error codes mapped to the Temenos JS error shape. */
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

function exceptionResponse(error: HttpException, set: Set): Response {
  if (error.status >= 500) reportError(error, error.status)
  return errorResponse(
    error.status,
    {
      message: error.message,
      code: error.code,
      ...(error.description !== undefined && { description: error.description }),
      ...(error.details !== undefined && { details: error.details }),
    },
    set,
  )
}

/** Asks the app's database provider whether `error` is a constraint violation. */
function classify(error: unknown): { violation: DatabaseViolation; app: unknown } | undefined {
  const registry = currentRegistry()
  const provider = getProvider(registry, Database)
  if (!registry || !provider?.classify) return undefined
  try {
    const violation = provider.classify(error)
    return violation ? { violation, app: registry.app } : undefined
  } catch {
    return undefined // a broken classifier must not hide the original error: it becomes a 500
  }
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
 * Global error handler of `createApp()`: turns thrown `HttpException`s, Elysia's own errors,
 * database constraint violations (through the database provider's `classify`) and anything
 * unexpected into the standard error body. Unexpected errors answer a generic 500 (the
 * stack is added only when `NODE_ENV` is `development`) and are reported with the request id.
 * Must be installed after the validation handler, which claims validation errors first.
 */
export const errorHandler = new Elysia({ name: 'temenos:errors' }).onError(
  { as: 'global' },
  ({ code, error, set, request, server }) => {
    webhookState.release(request) // a failed webhook handler is not a delivered one
    if (error instanceof HttpException) return exceptionResponse(error, set as Set)

    // `if (error) throw error` after a `service()` call: the other service failed or refused
    const call = serviceErrorOf(error)
    if (call) {
      const { value } = error as { value?: { code?: unknown } }
      logger.warn('a call to another service failed', {
        service: call.service,
        status: call.status,
        ...(typeof value?.code === 'string' && { code: value.code }),
      })
      return call.status >= 400 && call.status < 500
        ? errorResponse(
            502,
            { message: `The '${call.service}' service refused the request`, code: 'BAD_GATEWAY' },
            set as Set,
          )
        : errorResponse(
            503,
            {
              message: `The '${call.service}' service is unavailable`,
              code: 'SERVICE_UNAVAILABLE',
            },
            set as Set,
          )
    }

    const known = typeof code === 'string' ? ELYSIA_ERRORS[code] : undefined
    if (known) {
      const answer = () =>
        errorResponse(known.status, { message: known.message, code: known.code }, set as Set)
      if (code !== 'NOT_FOUND') return answer()
      // a path with no route still uses the client's budget: probing for paths is limited too
      const limited = (() => {
        try {
          return countNotFound(request, server as never, set as never)
        } catch (refused) {
          return Promise.reject(refused)
        }
      })()
      if (!limited) return answer()
      return limited.then(answer, (refused) =>
        refused instanceof HttpException ? exceptionResponse(refused, set as Set) : answer(),
      )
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

    // a database constraint: the module's own error when one claims it, else DESIGN §9's mapping
    const database = classify(error)
    if (database) {
      const { constraint } = database.violation
      const mapped = constraint
        ? constraintError(database.app as Parameters<typeof constraintError>[0], constraint)
        : undefined
      if (mapped)
        return exceptionResponse(mapped(undefined, { cause: error }) as HttpException, set as Set)
      const { status, body } = violationResponse(database.violation)
      return errorResponse(status, body, set as Set)
    }

    // the database gave up waiting: the app is overloaded, not broken, so the client may retry (ADR-132)
    const timedOut = databaseTimeout(currentRegistry(), error)
    if (timedOut) {
      logger.warn(
        timedOut === 'statement'
          ? 'a database statement ran past its statement timeout'
          : 'no database connection came free in time',
        { err: error },
      )
      ;(set as Set).headers['retry-after'] = '1'
      return errorResponse(
        503,
        {
          message:
            timedOut === 'statement'
              ? 'The database took too long to answer'
              : 'The database is too busy to take the request',
          code: 'DATABASE_TIMEOUT',
        },
        set as Set,
      )
    }

    return internalError(error, set as Set)
  },
)
