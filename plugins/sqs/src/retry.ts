import type { JobRetry } from 'temenos'

/** Seconds a retry waits: `delay`, then the same again (fixed) or doubled each time (exponential). */
export function retryDelayMs(retry: JobRetry, attempt: number): number {
  return (retry.backoff === 'exponential' ? retry.delay * 2 ** (attempt - 1) : retry.delay) * 1000
}

/** A queue name SQS accepts (letters, digits, `-` and `_`, at most 80) from a prefix and a job name. */
export function queueName(prefix: string, job: string): string {
  const name = `${prefix}${job.replace(/[^A-Za-z0-9_-]/g, '_')}`
  if (name.length > 80) {
    throw new Error(`sqs: the queue name '${name}' is longer than the 80 characters SQS allows`)
  }
  return name
}
