import { useState } from 'react'
import { count } from '../../../user-dashboard/src/lib/words'
import { useLive } from '../lib/live'

const HALF_HOUR = 30 * 60_000
const range = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const hour = new Intl.DateTimeFormat(undefined, { hour: 'numeric' })

/**
 * The last 24 hours in half hours: `{ start, jobs: { name: { done: [], failed: [] } } }`, or null
 * when the queue cannot tell (or not now). Asked for once a minute.
 */
export function useDay() {
  const { data } = useLive('/history', 60_000)
  return data?.jobs ? data : null
}

const sum = (list) => list.reduce((a, b) => a + b, 0)

/** How much ended well, in words: never "100%" while something failed. */
export function rateOf({ done, failed }) {
  const all = done + failed
  if (all === 0) return undefined
  if (failed === 0) return '100%'
  return done === 0 ? '0%' : `${Math.min((done / all) * 100, 99.9).toFixed(1)}%`
}

/** One job's day, or everyone's. */
export function dayOf(day, name) {
  const all = name === undefined ? Object.values(day.jobs) : [day.jobs[name]].filter(Boolean)
  const row = (of) => Array.from({ length: day.points }, (_, i) => sum(all.map((j) => j[of][i])))
  const [done, failed] = [row('done'), row('failed')]
  return { done, failed, total: { done: sum(done), failed: sum(failed) } }
}

/** When half hour `i` starts, which also names its bar. */
const startOf = (day, i) => day.start + i * HALF_HOUR

/** The clock at every sixth hour of the reader, away from the ends. */
function ticksOf(day) {
  return Array.from({ length: day.points }, (_, i) => new Date(startOf(day, i)))
    .map((at, i) => ({ at, i }))
    .filter(
      ({ at, i }) => at.getHours() % 6 === 0 && at.getMinutes() < 30 && i > 1 && i < day.points - 7,
    )
}

function Row({ day, of, label, values, over }) {
  const top = Math.max(1, ...values)
  return (
    <div className={`row ${of}`}>
      <span className="what">{label}</span>
      <span className="top">{count(top)}</span>
      <ol>
        {values.map((n, i) => (
          <li key={startOf(day, i)} className={over === i ? 'over' : ''}>
            <i style={{ height: n ? `max(3px, ${(n / top) * 100}%)` : 0 }} />
          </li>
        ))}
      </ol>
    </div>
  )
}

/**
 * Finished above failed, over the same hours. Each has a scale of its own, since a few failures
 * would not show beside thousands of finished jobs.
 */
export function Timeline({ day }) {
  const [over, setOver] = useState(null)
  const { done, failed, total } = dayOf(day)
  const point = (e) => {
    const box = e.currentTarget.getBoundingClientRect()
    const i = Math.floor(((e.clientX - box.left) / box.width) * day.points)
    setOver(i >= 0 && i < day.points ? i : null)
  }
  const at = (i) => `${((i + 0.5) / day.points) * 100}%`
  const words = (i) => {
    const start = startOf(day, i)
    return range.formatRange(start, start + HALF_HOUR)
  }
  return (
    <figure className="timeline">
      <p className="sr">
        In the last 24 hours {count(total.done)} jobs finished and {count(total.failed)} failed.
      </p>
      <Row day={day} of="done" label="Finished" values={done} over={over} />
      <Row day={day} of="failed" label="Failed" values={failed} over={over} />
      <div className="hours" aria-hidden="true">
        {ticksOf(day).map(({ at: time, i }) => (
          <span key={i} style={{ left: `${(i / day.points) * 100}%` }}>
            {hour.format(time)}
          </span>
        ))}
        <span className="now">Now</span>
      </div>
      <div className="point" onPointerMove={point} onPointerLeave={() => setOver(null)}>
        {over !== null && (
          <>
            <hr style={{ left: at(over) }} />
            <div className="tip" style={{ left: `clamp(76px, ${at(over)}, calc(100% - 76px))` }}>
              <span>{words(over)}</span>
              <b>{count(done[over])} finished</b>
              <b className={failed[over] ? 'bad' : ''}>{count(failed[over])} failed</b>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}

/** One job's day in the height of a line: a bar per half hour, its failed part in red. */
export function Strip({ day, name }) {
  const { done, failed, total } = dayOf(day, name)
  if (total.done + total.failed === 0) return <span className="muted">No runs</span>
  const top = Math.max(...done.map((n, i) => n + failed[i]))
  return (
    <span
      className="strip"
      role="img"
      aria-label={`${count(total.done)} finished, ${count(total.failed)} failed`}
      title={`Last 24 hours: ${count(total.done)} finished, ${count(total.failed)} failed`}
    >
      {done.map((n, i) => {
        const all = n + failed[i]
        return (
          <i
            key={startOf(day, i)}
            className={all ? 'some' : ''}
            style={
              all
                ? {
                    height: `${25 + (all / top) * 75}%`,
                    '--bad-part': failed[i] ? `max(4px, ${(failed[i] / all) * 100}%)` : '0px',
                  }
                : undefined
            }
          />
        )
      })}
    </span>
  )
}
