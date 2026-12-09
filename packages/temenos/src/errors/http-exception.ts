import { TemenosConfigError } from './config-error'
import { REASON_PHRASES } from './http-status'

/** Options every exception accepts. */
export interface HttpExceptionOptions {
  /** The error that caused this one. Logged, never sent to the client. */
  cause?: unknown
  /** A longer explanation for the client, sent as `description`. */
  description?: string
  /** Extra data for the client, sent as `details`. */
  details?: unknown
  /** Replaces the default `code`. */
  code?: string
}

/**
 * An error that becomes an HTTP error response. Throw it, or one of the built-in subclasses
 * (`NotFoundException`, `ConflictException`, …), from any handler or service.
 *
 * @example
 * import { HttpException } from 'temenos'
 *
 * throw new HttpException('Library is closed', 503, { code: 'LIBRARY_CLOSED' })
 */
export class HttpException extends Error {
  override readonly name: string = 'HttpException'
  readonly status: number
  readonly code: string
  readonly description?: string
  readonly details?: unknown

  constructor(message: string | undefined, status: number, options: HttpExceptionOptions = {}) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new TemenosConfigError(
        `HttpException status must be a whole number from 400 to 599, got ${status}. Return the value from the handler for success statuses.`,
      )
    }
    super(message ?? REASON_PHRASES[status] ?? 'Error', { cause: options.cause })
    this.status = status
    this.code = options.code ?? defaultCode(status)
    if (options.description !== undefined) this.description = options.description
    if (options.details !== undefined) this.details = options.details
  }
}

/** `404` → `NOT_FOUND`, an unknown status → `HTTP_ERROR`. */
export function defaultCode(status: number): string {
  if (status === 418) return 'IM_A_TEAPOT'
  const phrase = REASON_PHRASES[status]
  return phrase
    ? phrase
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
    : 'HTTP_ERROR'
}
