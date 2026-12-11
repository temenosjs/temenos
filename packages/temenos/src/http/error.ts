/** Why an `http` call failed. */
export type HttpErrorReason = 'status' | 'timeout' | 'network'

/**
 * A call made with `http` failed, after its retries: the other side answered with an error status
 * (`reason: 'status'`, with `status`, `headers` and `body`), did not answer in time, or could not be
 * reached.
 */
export class HttpError extends Error {
  override readonly name = 'HttpError'
  readonly reason: HttpErrorReason
  readonly method: string
  /** The address without its query string (it can hold tokens). */
  readonly url: string
  /** The status the other side answered with; undefined for a timeout or a network failure. */
  readonly status: number | undefined
  readonly headers: Headers | undefined
  /** The answer's body as text (cut at 4 KB), when there was one. */
  readonly body: string | undefined

  constructor(init: {
    reason: HttpErrorReason
    method: string
    url: string
    status?: number
    headers?: Headers
    body?: string
    cause?: unknown
  }) {
    super(
      init.reason === 'status'
        ? `${init.method} ${init.url} answered ${init.status}`
        : init.reason === 'timeout'
          ? `${init.method} ${init.url} timed out`
          : `${init.method} ${init.url} could not be reached`,
      { cause: init.cause },
    )
    this.reason = init.reason
    this.method = init.method
    this.url = init.url
    this.status = init.status
    this.headers = init.headers
    this.body = init.body
  }
}
