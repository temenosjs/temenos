/** The parts of a client's answer `unwrap()` reads. */
export interface ApiAnswer {
  data: unknown
  error: { status: unknown; value: unknown } | null
  status?: number
}

/**
 * A failed API call, as `unwrap()` throws it: the fields of the API's error body, by name. Show
 * `message` to people, compare `code` in code, and log `requestId`: the API's log line has the same.
 */
export class ApiError extends Error {
  override readonly name = 'ApiError'
  /** The HTTP status; `502` when the API could not be reached. */
  readonly status: number
  /** The stable code, such as `NOT_FOUND`; `API_UNREACHABLE` when there was no answer. */
  readonly code: string
  readonly requestId: string
  /** The fields that did not pass, for `400 VALIDATION_FAILED`; otherwise empty. */
  readonly fields: readonly { path: string; message: string }[]
  /** What the API added to the error, if anything. */
  readonly details: unknown

  constructor(status: number, value: unknown) {
    const body = (typeof value === 'object' && value !== null ? value : {}) as {
      message?: unknown
      code?: unknown
      requestId?: unknown
      fields?: unknown
      details?: unknown
    }
    // what fetch() threw; the runtime gives it a `code` of its own (`ECONNREFUSED`)
    const unreachable = value instanceof Error
    super(
      unreachable
        ? 'The API could not be reached'
        : typeof body.message === 'string'
          ? body.message
          : `The API answered ${status}`,
      unreachable ? { cause: value } : undefined,
    )
    this.status = unreachable ? 502 : status
    this.code = unreachable
      ? 'API_UNREACHABLE'
      : typeof body.code === 'string'
        ? body.code
        : 'UNKNOWN_ERROR'
    this.requestId = typeof body.requestId === 'string' ? body.requestId : ''
    this.fields = Array.isArray(body.fields) ? body.fields : []
    this.details = body.details
  }
}

/**
 * Is this an error of an API call, and (with `code`) that one? Reads the name and not the class, so
 * it also knows an error that a kit sent from its server to the browser.
 *
 * @example
 * if (isApiError(error, 'NOT_FOUND')) notFound()
 */
export function isApiError(error: unknown, code?: string): error is ApiError {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'ApiError' &&
    (code === undefined || (error as { code?: unknown }).code === code)
  )
}

/**
 * The data of a call, or an `ApiError` thrown: what loaders, server components and TanStack Query
 * want.
 *
 * @example
 * const book = await unwrap(api.books({ id }).get())
 *
 * @example
 * useQuery({ queryKey: ['books'], queryFn: () => unwrap(api.books.get()) })
 */
export async function unwrap<Answer extends ApiAnswer>(
  answer: Answer | Promise<Answer>,
): Promise<Extract<Answer, { error: null }>['data']> {
  const { data, error, status } = await answer
  if (error) throw new ApiError(Number(error.status) || 500, error.value)
  // an answer without a body: the client reads it as empty text
  if (status === 204) return null as Extract<Answer, { error: null }>['data']
  return data as Extract<Answer, { error: null }>['data']
}
