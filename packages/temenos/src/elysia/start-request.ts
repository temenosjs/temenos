/** Requests made only to start an app's plugins: they are not logged or counted. */
const made = new WeakSet<Request>()

/**
 * A request that starts the plugins of an app that is not listening (a script, a test): every
 * plugin starts on an app's first request. Nothing answers its path, and the request log and
 * `/metrics` leave it out.
 */
export function startRequest(): Request {
  const request = new Request('http://localhost/__temenos_start')
  made.add(request)
  return request
}

export function isStartRequest(request: Request): boolean {
  return made.has(request)
}
