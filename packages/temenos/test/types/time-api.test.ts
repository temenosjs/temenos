import { expect, it } from 'bun:test'
import * as time from '../../src/time'

it('exports exactly the public time API (runtime values)', () => {
  expect(Object.keys(time).sort()).toEqual(
    [
      'addMinutes',
      'formatLocal',
      'hoursBefore',
      'hoursUntil',
      'isOnTheHour',
      'localDay',
      'localHour',
    ].sort(),
  )
})
