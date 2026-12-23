// Hono on the runtime it was started with, the way its documentation does it for each.
import { port } from './schemas.js'

type Fetch = (request: Request, env?: never) => Response | Promise<Response>
export async function serve(fetch: Fetch): Promise<void> {
  if (process.versions.bun) {
    Bun.serve({ port, fetch: (request, server) => fetch(request, { server } as never) })
  } else {
    const { serve: onNode } = await import('@hono/node-server')
    onNode({ fetch: (request, env) => fetch(request, env as never), port })
  }
}
