/**
 * Passing a long-lived answer (Server-Sent Events) through a gateway. An ordinary forwarded call
 * is read whole, with retries and a time limit on the whole answer; a stream never ends, so it is
 * sent on as it arrives: the time limit covers only the wait for the service's headers, there is
 * no retry, and the stream to the service closes when the browser leaves.
 */

/** A browser asking for an event stream. */
export function wantsStream(request: Request): boolean {
  return (
    request.method.toUpperCase() === 'GET' &&
    (request.headers.get('accept') ?? '').toLowerCase().includes('text/event-stream')
  )
}

export interface StreamCall {
  /** The service's address of the call, with path and query. */
  url: string
  headers: Headers
  /** The browser's request: when it goes away, the call to the service is ended. */
  signal: AbortSignal
  /** How long to wait for the service's headers, in milliseconds. */
  timeout: number
  fetch: typeof fetch
  fail(status: 503 | 504, code: string, message: string): Response
  name: string
}

/** Headers of one connection, or that no longer describe a body passed on as it arrives. */
const DROPPED = ['connection', 'keep-alive', 'transfer-encoding', 'content-length']

export async function forwardStream(call: StreamCall): Promise<Response> {
  const ended = new AbortController()
  let late = false
  const timer = setTimeout(() => {
    late = true
    ended.abort(new Error('no headers in time'))
  }, call.timeout)
  const leave = () => ended.abort(call.signal.reason)
  if (call.signal.aborted) leave()
  else call.signal.addEventListener('abort', leave, { once: true })
  let answer: Response
  try {
    answer = await call.fetch(call.url, {
      method: 'GET',
      headers: call.headers,
      signal: ended.signal,
      // to this service only: a redirect is not followed with the service token
      redirect: 'manual',
      // never let a proxy or the runtime decompress and buffer it
      decompress: false,
    } as RequestInit)
  } catch {
    call.signal.removeEventListener('abort', leave)
    return late
      ? call.fail(504, 'SERVICE_TIMEOUT', `'${call.name}' did not answer in time`)
      : call.fail(503, 'SERVICE_UNAVAILABLE', `'${call.name}' could not be reached`)
  } finally {
    clearTimeout(timer)
  }
  const headers = new Headers(answer.headers)
  for (const name of DROPPED) headers.delete(name)
  if (!answer.body) {
    call.signal.removeEventListener('abort', leave)
    return new Response(null, { status: answer.status, headers })
  }
  const reader = answer.body.getReader()
  // pass each chunk on as it comes, and end the service's stream when the browser stops reading
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          call.signal.removeEventListener('abort', leave)
          controller.close()
        } else controller.enqueue(chunk.value)
      } catch {
        call.signal.removeEventListener('abort', leave)
        try {
          controller.close()
        } catch {}
      }
    },
    cancel(reason) {
      call.signal.removeEventListener('abort', leave)
      ended.abort(reason)
      reader.cancel(reason).catch(() => {})
    },
  })
  return new Response(body, { status: answer.status, headers })
}
