import { AsyncLocalStorage } from 'node:async_hooks'
import { Elysia } from 'elysia'

export type RequestContext = {
  requestId: string
  user: { id: string } | null
  tx: unknown
  outbox: unknown[]
}

export const storage = new AsyncLocalStorage<RequestContext>()

export const currentContext = (): RequestContext => {
  const c = storage.getStore()
  if (!c) throw new Error('No request context: called outside a request or job')
  return c
}

/**
 * Candidate: enterWith in onRequest (no wrapping of the handler chain).
 * `enterWith` sets the store for the rest of the current async execution.
 */
export const withContextEnter = new Elysia({ name: 'ctx-enter' }).onRequest(() => {
  storage.enterWith({ requestId: crypto.randomUUID(), user: null, tx: null, outbox: [] })
})
