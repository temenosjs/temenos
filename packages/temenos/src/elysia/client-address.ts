import type { AnyElysia } from 'elysia'
import { getContext, noteClientAddress } from '../context'
import { clientAddress } from './rate-limit'
import { markSync } from './sync-hook'

type Server = Parameters<typeof clientAddress>[1]

/**
 * Lets `currentRequest().ip` answer the client address, read the same way as the rate limit reads
 * it (`trustProxy`). Only worked out when something asks. Part of `createApp()`.
 */
export function clientAddressOf<const App extends AnyElysia>(app: App, trustProxy: number): App {
  const onRequest = ({ request, server }: { request: Request; server: Server }) => {
    const context = getContext()
    if (!context) return
    noteClientAddress(context, () => {
      const address = clientAddress(request, server, trustProxy)
      return address === 'unknown' ? null : address
    })
  }
  app.onRequest(onRequest as never)
  markSync(app, 'request', onRequest)
  return app
}
