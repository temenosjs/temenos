import { logger } from '../logger'

/**
 * Records an unexpected error through the app logger (which adds the request id and removes
 * secrets). The `ErrorTracker` contract will also receive it once plugins land.
 */
export function reportError(error: unknown, status: number): void {
  logger.error('request failed', {
    status,
    err: error instanceof Error ? error : new Error(String(error)),
  })
}
