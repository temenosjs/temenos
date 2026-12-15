import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { ServiceUnavailableException } from '../errors/exceptions'
import { logger } from '../logger'
import { HttpError } from './error'

/** Options of `circuitBreaker()`. */
export interface CircuitBreakerOptions {
  /** Shown in errors and logs: `'payment-gateway'`. Default `'circuit'`. */
  name?: string
  /** Failures within `within` that open the circuit. Default 5. */
  failures?: number
  /** The window failures are counted in. Default `'30s'`. */
  within?: Duration
  /** How long the circuit stays open before one trial call is let through. Default `'15s'`. */
  resetAfter?: Duration
  /**
   * Whether a thrown error counts as a failure. Default: every error, except an `HttpError` for a
   * 4xx answer (other than 429), which means the other side is up and refused the request.
   */
  isFailure?: (error: unknown) => boolean
}

/** Thrown, without calling the function, while a circuit is open. Answers `503` if it reaches a client. */
export class CircuitOpenError extends ServiceUnavailableException {
  override readonly name = 'CircuitOpenError'
  /** Seconds until a trial call is let through. */
  readonly retryAfter: number
  constructor(name: string, retryAfter: number) {
    super(`'${name}' is failing; calls are paused for ${retryAfter} more second(s)`, {
      code: 'CIRCUIT_OPEN',
    })
    this.retryAfter = retryAfter
  }
}

/** Where a breaker stands: `closed` (calls go through), `open` (calls fail fast), `half-open` (one trial call). */
export type CircuitState = 'closed' | 'open' | 'half-open'

/** A function guarded by `circuitBreaker()`: call it like the original. */
export interface CircuitBreaker<Args extends unknown[], Result> {
  (...args: Args): Promise<Result>
  /** `'closed'` (calls go through), `'open'` (refused at once) or `'half-open'` (one trial call). */
  readonly state: CircuitState
  /** Close the circuit and forget the failures. */
  reset(): void
  /** @internal Runs another function under this circuit's state (the `breaker` option of `http`). */
  readonly guard: <T>(work: () => Promise<T>) => Promise<T>
}

const defaultIsFailure = (error: unknown) =>
  !(
    error instanceof HttpError &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 429
  )

/**
 * Stops calling something that keeps failing. After `failures` failed calls within `within` the
 * circuit opens and calls throw `CircuitOpenError` at once, instead of waiting on a dead service;
 * after `resetAfter` one call is let through, and its result closes the circuit or opens it again.
 * The state is in this process's memory: each instance protects itself.
 *
 * @example
 * import { circuitBreaker } from 'temenos'
 *
 * const charge = circuitBreaker(callGateway, { name: 'gateway', failures: 5, resetAfter: '15s' })
 * await charge(member, fine)
 */
export function circuitBreaker<Args extends unknown[], Result>(
  fn: (...args: Args) => Promise<Result> | Result,
  options: CircuitBreakerOptions = {},
): CircuitBreaker<Args, Result> {
  const name = options.name ?? 'circuit'
  const threshold = options.failures ?? 5
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new TemenosConfigError(
      `circuitBreaker('${name}'): failures must be a whole number, 1 or more, got ${String(threshold)}.`,
    )
  }
  const within = toMilliseconds(options.within ?? '30s', `circuitBreaker('${name}') within`)
  const resetAfter = toMilliseconds(
    options.resetAfter ?? '15s',
    `circuitBreaker('${name}') resetAfter`,
  )
  if (within < 1 || resetAfter < 1) {
    throw new TemenosConfigError(
      `circuitBreaker('${name}'): within and resetAfter must be longer than zero.`,
    )
  }
  const isFailure = options.isFailure ?? defaultIsFailure

  let state: CircuitState = 'closed'
  let openedAt = 0
  let trialRunning = false
  let failureTimes: number[] = []

  const change = (next: CircuitState) => {
    if (state === next) return
    state = next
    logger.warn(`circuit '${name}' is now ${next}`)
  }

  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    const now = Date.now()
    if (state === 'open') {
      const wait = openedAt + resetAfter - now
      if (wait > 0) throw new CircuitOpenError(name, Math.ceil(wait / 1000))
      change('half-open')
    }
    if (state === 'half-open') {
      // one trial call at a time; the others are refused as if still open
      if (trialRunning) throw new CircuitOpenError(name, Math.max(1, Math.ceil(resetAfter / 1000)))
      trialRunning = true
    }
    const trial = state === 'half-open'
    try {
      const result = await work()
      if (trial) {
        failureTimes = []
        change('closed')
      }
      return result
    } catch (error) {
      if (isFailure(error)) {
        const at = Date.now()
        failureTimes = failureTimes.filter((t) => at - t < within)
        failureTimes.push(at)
        if (trial || failureTimes.length >= threshold) {
          openedAt = at
          change('open')
        }
      } else if (trial) {
        // the other side answered: it is up
        failureTimes = []
        change('closed')
      }
      throw error
    } finally {
      if (trial) trialRunning = false
    }
  }

  const wrapped = ((...args: Args) => guard(async () => fn(...args))) as CircuitBreaker<
    Args,
    Result
  >
  Object.defineProperties(wrapped, {
    state: { get: () => state },
    reset: {
      value: () => {
        failureTimes = []
        trialRunning = false
        change('closed')
      },
    },
    guard: { value: guard },
  })
  return wrapped
}
