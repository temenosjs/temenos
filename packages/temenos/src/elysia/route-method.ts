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
