/**
 * Services answered in this process instead of over the network (tests only): `testSystem()` and
 * `fakeService()` put a service here by name, and every `service()` client of that name sends its
 * calls to it, still through its timeout, retries, breaker and limit of calls in flight.
 */
export interface LocalService {
  handle(request: Request): Promise<Response>
}

export const localServices = new Map<string, LocalService>()

/** A `fetch` that hands the request to `local`, ending it early when the call's signal aborts. */
export function localFetch(local: LocalService): typeof fetch {
  const call = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input as string, init)
    const signal = init?.signal
    if (!signal) return local.handle(request)
    if (signal.aborted) return Promise.reject(signal.reason)
    return new Promise<Response>((resolve, reject) => {
      const stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
      local.handle(request).then(
        (answer) => {
          signal.removeEventListener('abort', stop)
          resolve(answer)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', stop)
          reject(error)
        },
      )
    })
  }
  return call as typeof fetch
}
