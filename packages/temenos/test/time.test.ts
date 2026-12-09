import { describe, expect, it } from 'bun:test'
import { createApp, routes } from '../src'
import { runWithContext } from '../src/context'
import {
  addMinutes,
  formatLocal,
  hoursBefore,
  hoursUntil,
  isOnTheHour,
  localDay,
  localHour,
} from '../src/time'

// 2026-03-10 20:30:00 UTC = 2026-03-11 02:00 in Asia/Kolkata (UTC+5:30)
const instant = new Date('2026-03-10T20:30:00Z')
const kolkata = { timezone: 'Asia/Kolkata' }

describe('local calendar values', () => {
  it('defaults to UTC outside an app', () => {
    expect(localDay(instant)).toBe('2026-03-10')
    expect(localHour(instant)).toBe(20)
  })
  it('uses the timezone override', () => {
    expect(localDay(instant, kolkata)).toBe('2026-03-11')
    expect(localHour(instant, kolkata)).toBe(2)
  })
  it('handles daylight saving', () => {
    const summer = new Date('2026-07-01T22:30:00Z')
    expect(localHour(summer, { timezone: 'Europe/Paris' })).toBe(0)
    expect(localDay(summer, { timezone: 'Europe/Paris' })).toBe('2026-07-02')
  })
  it('midnight is hour 0, not 24', () => {
    expect(localHour(new Date('2026-03-10T00:00:00Z'))).toBe(0)
  })
  it('accepts numbers and ISO strings', () => {
    expect(localDay(instant.getTime(), kolkata)).toBe('2026-03-11')
    expect(localDay('2026-03-10T20:30:00Z', kolkata)).toBe('2026-03-11')
  })
  it('rejects an invalid date or timezone with the fix', () => {
    expect(() => localDay('nope')).toThrow(/not a valid date/)
    expect(() => localDay(instant, { timezone: 'Mars/Base' })).toThrow(/not a known timezone/)
  })
})

describe('formatLocal', () => {
  it('formats with the default pattern', () => {
    expect(formatLocal(instant, undefined, kolkata)).toBe('2026-03-11 02:00')
  })
  it('formats with tokens', () => {
    expect(formatLocal(instant, 'DD/MM/YYYY HH:mm:ss', kolkata)).toBe('11/03/2026 02:00:00')
  })
})

describe('arithmetic', () => {
  it('addMinutes adds and subtracts', () => {
    expect(addMinutes(instant, 45).toISOString()).toBe('2026-03-10T21:15:00.000Z')
    expect(addMinutes(instant, -30).toISOString()).toBe('2026-03-10T20:00:00.000Z')
  })
  it('hoursUntil counts from a given moment', () => {
    expect(hoursUntil(addMinutes(instant, 90), instant)).toBe(1.5)
    expect(hoursUntil(addMinutes(instant, -60), instant)).toBe(-1)
  })
  it('hoursUntil defaults to now', () => {
    const inTwo = new Date(Date.now() + 2 * 3_600_000)
    expect(hoursUntil(inTwo)).toBeGreaterThan(1.99)
    expect(hoursUntil(inTwo)).toBeLessThanOrEqual(2)
  })
  it('hoursBefore goes back', () => {
    expect(hoursBefore(instant, 24).toISOString()).toBe('2026-03-09T20:30:00.000Z')
  })
})

describe('isOnTheHour', () => {
  it('is true only at minute 0 of the local clock', () => {
    expect(isOnTheHour(new Date('2026-03-10T20:00:00Z'))).toBe(true)
    expect(isOnTheHour(instant)).toBe(false)
    // 20:30 UTC is 02:00 in Kolkata
    expect(isOnTheHour(instant, kolkata)).toBe(true)
    expect(isOnTheHour(new Date('2026-03-10T20:00:00Z'), kolkata)).toBe(false)
  })
  it('is false when seconds are set', () => {
    expect(isOnTheHour(new Date('2026-03-10T20:00:01Z'))).toBe(false)
    expect(isOnTheHour(new Date('2026-03-10T20:00:00.500Z'))).toBe(false)
  })
})

describe('app timezone', () => {
  const app = createApp({ timezone: 'Asia/Kolkata' }).use(
    routes('/clock').get(
      '/',
      () => ({
        day: localDay(instant),
        hour: localHour(instant),
        text: formatLocal(instant),
        override: localHour(instant, { timezone: 'UTC' }),
      }),
      { public: true },
    ),
  )
  it('is used inside a request', async () => {
    const res = await app.handle(new Request('http://localhost/clock'))
    expect(await res.json()).toEqual({
      day: '2026-03-11',
      hour: 2,
      text: '2026-03-11 02:00',
      override: 20,
    })
  })
  it('two apps keep their own timezone', async () => {
    const other = createApp({ timezone: 'America/New_York' }).use(
      routes('/clock').get('/', () => localHour(instant), { public: true }),
    )
    const [a, b] = await Promise.all([
      app.handle(new Request('http://localhost/clock')),
      other.handle(new Request('http://localhost/clock')),
    ])
    expect(((await a.json()) as { hour: number }).hour).toBe(2)
    expect(await b.json()).toBe(16)
  })
  it('falls back to UTC in a job run without an app', () => {
    expect(runWithContext({ requestId: 'r' }, () => localHour(instant))).toBe(20)
  })
})
