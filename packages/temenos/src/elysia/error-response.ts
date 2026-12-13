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
  const { message: written, code, ...extra } = body
  const context = getContext()
  const translated = context?.i18n?.translate(code, written, extra.details)
  const message = translated?.message ?? written
  const payload = {
    statusCode: status,
    error: REASON_PHRASES[status] ?? 'Error',
    message,
    code,
    requestId: getContext()?.requestId,
    ...extra,
  }
  const headers = set.headers as Record<string, string>
  const existingVary = Object.entries(headers).find(([k]) => k.toLowerCase() === 'vary')?.[1]
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...headers,
      'content-type': 'application/json',
      ...(translated && {
        'content-language': translated.locale,
        vary: existingVary ? `${existingVary}, Accept-Language` : 'Accept-Language',
      }),
    },
  })
}
