import { Elysia } from 'elysia'
import { enterContext, resolveRequestId } from '../context'
import { noteRequestContext, noteRequestId } from './timeout'

/**
 * Starts the request context for every request and echoes the request id in the `x-request-id`
 * response header (also on error responses). Part of `createApp()`.
 */
export const requestContext = new Elysia({ name: 'temenos:request-context' }).onRequest(
  ({ request, set }) => {
    const context = enterContext({
      requestId: resolveRequestId(request.headers.get('x-request-id')),
    })
    set.headers['x-request-id'] = context.requestId
    noteRequestId(request, context.requestId)
    noteRequestContext(request, context)
  },
)
