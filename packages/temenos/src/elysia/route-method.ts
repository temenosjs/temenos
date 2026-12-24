/**
 * The method a route of this request is registered under: Elysia keeps a WebSocket route as `WS`,
 * while the browser's upgrade request is a `GET` with `Upgrade: websocket`. Hooks that look a route
 * up by method use this, so a WebSocket route's own options (`public`, `rateLimit`, `csrf`) apply.
 */
export function routeMethod(request: Request): string {
  return request.method === 'GET' && isUpgrade(request) ? 'WS' : request.method
}

/** A browser asking to open a WebSocket. */
export function isUpgrade(request: Request): boolean {
  return (request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket'
}

/**
 * The route that answers `method` on `path` (a route pattern), as the router picks it: the route
 * declared for that method; for a `HEAD` without one, the `GET` route; only then an `.all()` route.
 * Hooks that read a route's own options (`public`, `csrf`, `rateLimit`, `bodyLimit`) use this, so
 * the options of an `.all()` route never stand in for those of a route with its own method.
 */
export function routeFor<Route extends { method: string; path: string }>(
  routes: readonly Route[],
  method: string,
  path: string,
): Route | undefined {
  let head: Route | undefined
  let all: Route | undefined
  for (const route of routes) {
    if (route.path !== path) continue
    if (route.method === method) return route
    if (route.method === 'ALL') all ??= route
    else if (method === 'HEAD' && route.method === 'GET') head ??= route
  }
  return head ?? all
}
