import { getContext } from '../context'
import { logger } from '../logger'
import { sanitizeError } from '../logger/redact'
import { ErrorTracker } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'
import { recordRequestError } from '../tracing'

/**
 * Records an unexpected error through the app logger (which adds the request id and removes
 * secrets) and passes it to the `ErrorTracker` provider when one is installed.
 */
export function reportError(error: unknown, status: number): void {
  const err = error instanceof Error ? error : new Error(String(error))
  logger.error('request failed', { status, err })
  recordRequestError(err)
  const tracker = getProvider(currentRegistry(), ErrorTracker)
  if (!tracker) return
  const context = getContext()
  try {
    tracker.capture(sanitizeError(err), {
      status,
      requestId: context?.requestId,
      userId: (context?.user as { id?: unknown } | null)?.id,
    })
  } catch (trackerError) {
    logger.error('error tracker failed', { err: trackerError })
  }
}
