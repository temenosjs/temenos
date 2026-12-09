import { getContext } from '../context'
import { REASON_PHRASES } from '../errors/http-status'

interface ErrorBody {
  message: string
  code: string
  [extra: string]: unknown
}

/** Builds the standard error response (DESIGN §9) with the current request id. */
export function errorResponse(
  status: number,
  body: ErrorBody,
  set: { status?: number | string; headers: Record<string, unknown> },
): Response {
  set.status = status
  const { message, code, ...extra } = body
  const payload = {
    statusCode: status,
    error: REASON_PHRASES[status] ?? 'Error',
    message,
    code,
    requestId: getContext()?.requestId,
    ...extra,
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...(set.headers as Record<string, string>), 'content-type': 'application/json' },
  })
}
