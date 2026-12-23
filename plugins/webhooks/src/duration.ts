import type { Duration } from 'temenos'

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** A duration as milliseconds: a number is seconds, as everywhere in Temenos JS. */
export function toMs(value: Duration, what: string): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value * 1000
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(String(value))
  if (!match)
    throw new Error(
      `webhooks(): ${what} must be a duration such as '30s', '5m' or '2h', got '${value}'.`,
    )
  return Number(match[1]) * (UNITS[match[2] as string] as number)
}
