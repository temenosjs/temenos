import { TemenosConfigError } from './errors/config-error'

/** A length of time: a number of seconds, or a string like `'500ms'`, `'10s'`, `'5m'`, `'2h'`, `'1d'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/**
 * Seconds in `value` (may be fractional). A bare number is already seconds and is passed through
 * unchecked, as it was before these options took a `Duration`.
 */
export function toSeconds(value: Duration, what = 'duration'): number {
  return typeof value === 'number' ? value : toMilliseconds(value, what) / 1000
}

/** Milliseconds in `value`. A bare number means seconds. */
export function toMilliseconds(value: Duration, what = 'duration'): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new TemenosConfigError(`The ${what} must be zero or more seconds, got ${value}.`)
    }
    return value * 1000
  }
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value)
  if (!match) {
    throw new TemenosConfigError(
      `The ${what} '${value}' is not a duration. Use a number of seconds or a string like '500ms', '10s', '5m', '2h' or '1d'.`,
    )
  }
  return Number(match[1]) * (UNITS[match[2] as string] as number)
}
