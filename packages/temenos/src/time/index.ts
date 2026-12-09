import { getAppConfig } from '../app/config'
import { TemenosConfigError } from '../errors/config-error'
import { currentRegistry } from '../plugins/registry'

/** Accepted wherever a moment in time is expected. */
export type DateInput = Date | number | string

/** Options shared by the local-time functions. */
export interface TimeOptions {
  /**
   * IANA timezone to use instead of the app's `timezone`. Needed only outside a request or job
   * (scripts, tests) or to look at another zone.
   */
  timezone?: string
}

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000

function toDate(input: DateInput, fn: string): Date {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) {
    throw new TemenosConfigError(
      `${fn}(${String(input)}): not a valid date. Pass a Date, a timestamp in milliseconds or an ISO string such as '2026-03-10T20:30:00Z'.`,
    )
  }
  return date
}

/** The app's timezone inside a request or job, otherwise UTC. */
function zoneOf(options: TimeOptions | undefined): string {
  if (options?.timezone) return options.timezone
  const registry = currentRegistry()
  return registry ? getAppConfig(registry.app).timezone : 'UTC'
}

const formatters = new Map<string, Intl.DateTimeFormat>()

interface Parts {
  year: string
  month: string
  day: string
  hour: string
  minute: string
  second: string
}

function partsOf(date: Date, timezone: string, fn: string): Parts {
  let formatter = formatters.get(timezone)
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    } catch {
      throw new TemenosConfigError(
        `${fn}(): '${timezone}' is not a known timezone. Use an IANA name such as 'Asia/Kolkata' or 'UTC'.`,
      )
    }
    formatters.set(timezone, formatter)
  }
  const out: Record<string, string> = {}
  for (const part of formatter.formatToParts(date)) out[part.type] = part.value
  return out as unknown as Parts
}

/**
 * The calendar day of a moment in the app's timezone, as `'YYYY-MM-DD'`.
 *
 * @example
 * localDay(new Date('2026-03-10T20:30:00Z')) // '2026-03-11' when the app timezone is Asia/Kolkata
 */
export function localDay(date: DateInput, options?: TimeOptions): string {
  const p = partsOf(toDate(date, 'localDay'), zoneOf(options), 'localDay')
  return `${p.year}-${p.month}-${p.day}`
}

/** The hour of day (0 to 23) of a moment in the app's timezone. */
export function localHour(date: DateInput, options?: TimeOptions): number {
  return Number(partsOf(toDate(date, 'localHour'), zoneOf(options), 'localHour').hour)
}

/**
 * Formats a moment in the app's timezone. The pattern may use `YYYY`, `MM`, `DD`, `HH`, `mm` and
 * `ss`; everything else is kept as written. Default `'YYYY-MM-DD HH:mm'`.
 *
 * @example
 * formatLocal(date, 'DD/MM/YYYY HH:mm') // '11/03/2026 02:00'
 */
export function formatLocal(
  date: DateInput,
  pattern = 'YYYY-MM-DD HH:mm',
  options?: TimeOptions,
): string {
  const p = partsOf(toDate(date, 'formatLocal'), zoneOf(options), 'formatLocal')
  return pattern.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => {
    switch (token) {
      case 'YYYY':
        return p.year
      case 'MM':
        return p.month
      case 'DD':
        return p.day
      case 'HH':
        return p.hour
      case 'mm':
        return p.minute
      default:
        return p.second
    }
  })
}

/** A new `Date` that many minutes later (earlier when negative). */
export function addMinutes(date: DateInput, minutes: number): Date {
  return new Date(toDate(date, 'addMinutes').getTime() + minutes * MINUTE_MS)
}

/** Hours from `from` (default now) until `date`; negative when `date` has passed. May be fractional. */
export function hoursUntil(date: DateInput, from: DateInput = new Date()): number {
  return (toDate(date, 'hoursUntil').getTime() - toDate(from, 'hoursUntil').getTime()) / HOUR_MS
}

/** A new `Date` that many hours before `date`, for example a reminder time. */
export function hoursBefore(date: DateInput, hours: number): Date {
  return new Date(toDate(date, 'hoursBefore').getTime() - hours * HOUR_MS)
}

/** True when the local clock in the app's timezone shows exactly `HH:00:00`. */
export function isOnTheHour(date: DateInput, options?: TimeOptions): boolean {
  const d = toDate(date, 'isOnTheHour')
  const p = partsOf(d, zoneOf(options), 'isOnTheHour')
  return p.minute === '00' && p.second === '00' && d.getMilliseconds() === 0
}
