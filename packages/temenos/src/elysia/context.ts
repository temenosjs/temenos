import { Elysia } from 'elysia'
import { enterContext, noteRequest, resolveRequestId } from '../context'
import { SERVICE_TOKEN_HEADER } from '../services/token'
import { noteRequestContext, noteRequestId } from './timeout'

/**
 * Starts the request context for every request and echoes the request id in the `x-request-id`
 * response header (also on error responses). Part of `createApp()`.
 */
export const requestContext = new Elysia({ name: 'temenos:request-context' }).onRequest(
  ({ request, set }) => {
    const context = enterContext({
      // a call from another service brings a token, which `resolveUser` checks before any handler
      // runs: only such a call may keep an id that names a saga step
      requestId: resolveRequestId(
        request.headers.get('x-request-id'),
        request.headers.has(SERVICE_TOKEN_HEADER),
      ),
    })
    set.headers['x-request-id'] = context.requestId
    noteRequestId(request, context.requestId)
    noteRequestContext(request, context, set.headers)
    noteRequest(context, request)
  },
)
