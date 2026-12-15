import type { JobRetry } from 'temenos'

/** Waiting times of the delay queues, in ms. A delayed message hops through them until it is due. */
export const TIERS = [1_000, 5_000, 30_000, 120_000, 600_000, 3_600_000, 21_600_000, 86_400_000]

/** Seconds a retry waits: `delay`, then the same again (fixed) or doubled each time (exponential). */
export function retryDelayMs(retry: JobRetry, attempt: number): number {
  return (retry.backoff === 'exponential' ? retry.delay * 2 ** (attempt - 1) : retry.delay) * 1000
}
