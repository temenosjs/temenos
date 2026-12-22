import {
  Bar,
  Empty,
  Failed,
  Icon,
  Skeleton,
  Title,
} from '../../../user-dashboard/src/components/pieces'
import { Table } from '../../../user-dashboard/src/components/ui/table'
import { count, plural } from '../../../user-dashboard/src/lib/words'
import { firstLine, listOf, pageOf, STATES, sum, When } from '../lib/jobs'
import { useLive } from '../lib/live'
import { inWords } from '../lib/schedule'

const COUNTED = ['failed', 'waiting', 'delayed', 'active']

function Tile({ label, icon, value, href, bad }) {
  const className = value === undefined || value === 0 ? 'none' : bad ? 'bad' : ''
  const inside = (
    <>
      <span>
        <Icon name={icon} />
        {label}
      </span>
      <b>{value === undefined ? 'Not known' : count(value)}</b>
    </>
  )
  return href ? (
    <a className={className} href={`#${href}`}>
      {inside}
    </a>
  ) : (
    <div className={className}>{inside}</div>
  )
}

/** One sentence that says whether someone has to do something. */
function verdict(overview) {
  const failed = sum(overview, 'failed') ?? 0
  const parts = [
    failed > 0 && plural(failed, 'failed job'),
    overview.failedMessages > 0 && plural(overview.failedMessages, 'failed message'),
  ].filter(Boolean)
  if (parts.length === 0) return 'Nothing failed. The app is keeping up with its background work.'
  const one = failed + overview.failedMessages === 1
  return `${parts.join(' and ')} ${one ? 'needs' : 'need'} a look.`
}

function Kinds({ jobs }) {
  return (
    <Table className="kinds">
      <thead>
        <tr>
          <th>Job</th>
          {COUNTED.map((state) => (
            <th key={state}>{STATES[state].label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => (
          <tr key={j.name}>
            <td>
              <span className="name">
                <Icon name={j.cron ? 'cron' : 'jobs'} />
                <span>{j.name}</span>
              </span>
            </td>
            {COUNTED.map((state) => {
              const n = j.depth?.[state]
              return (
                <td key={state} className={!n ? 'muted' : state === 'failed' ? 'bad' : ''}>
                  {n && j.inspectable ? (
                    <a
                      href={`#${listOf(state, j.name)}`}
                      aria-label={`${count(n)} ${STATES[state].label.toLowerCase()}, ${j.name}`}
                    >
                      {count(n)}
                    </a>
                  ) : n === undefined ? (
                    <span title="The queue does not tell this">?</span>
                  ) : (
                    count(n)
                  )}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </Table>
  )
}

function LatestFailures() {
  const { data, error, reload } = useLive('/jobs?state=failed&limit=5')
  if (error && !data) return <Failed error={error} retry={reload} />
  if (!data) return <Skeleton rows={4} />
  if (data.jobs.length === 0)
    return (
      <p className="calm">
        <Icon name="done" />
        No failed jobs
      </p>
    )
  return (
    <ul className="events">
      {data.jobs.map((j) => (
        <li key={`${j.job}/${j.id}`}>
          <a href={`#${pageOf(j)}`}>
            <Icon name="failed" className="icon bad" />
            <span>
              <b>{j.job}</b>
              <small title={j.error}>{firstLine(j.error) || 'No error was kept'}</small>
            </span>
            <When value={j.finishedAt} />
          </a>
        </li>
      ))}
    </ul>
  )
}

function NextCrons({ jobs }) {
  const next = jobs
    .filter((j) => j.cron?.next)
    .sort((a, b) => new Date(a.cron.next) - new Date(b.cron.next))
    .slice(0, 5)
  return (
    <ul className="events">
      {next.map((j) => (
        <li key={j.name}>
          <a href="#/crons">
            <Icon name="cron" />
            <span>
              <b>{j.name}</b>
              <small>{inWords(j.cron.expression) ?? j.cron.expression}</small>
            </span>
            <When value={j.cron.next} />
          </a>
        </li>
      ))}
    </ul>
  )
}

export function Overview({ overview }) {
  const lists = overview.jobs.some((j) => j.inspectable)
  const crons = overview.jobs.some((j) => j.cron)
  return (
    <>
      <Bar trail={[['General'], ['Overview', 'overview']]} />
      <Title lead={verdict(overview)}>Background work</Title>
      <div className="tiles">
        {COUNTED.map((state) => (
          <Tile
            key={state}
            label={STATES[state].label}
            icon={STATES[state].icon}
            value={sum(overview, state)}
            href={lists ? listOf(state) : undefined}
            bad={state === 'failed'}
          />
        ))}
        <Tile
          label="Failed messages"
          icon="letter"
          value={overview.failedMessages}
          href="/messages"
          bad
        />
      </div>
      {overview.jobs.some((j) => !j.inspectable) && (
        <p className="muted note">
          This queue does not let anyone list its jobs, so there are only counts here.
        </p>
      )}
      <div className="split">
        <section>
          <header className="bar">
            <h2>Jobs</h2>
          </header>
          {overview.jobs.length === 0 ? (
            <Empty title="No jobs yet">
              Jobs and crons appear here once the app uses job() or cron().
            </Empty>
          ) : (
            <Kinds jobs={overview.jobs} />
          )}
        </section>
        <div>
          {lists && (
            <section>
              <header className="bar">
                <h2>Latest failures</h2>
                <a href={`#${listOf('failed')}`}>See all</a>
              </header>
              <LatestFailures />
            </section>
          )}
          {crons && (
            <section className={lists ? 'mt-7' : ''}>
              <header className="bar">
                <h2>Next crons</h2>
                <a href="#/crons">See all</a>
              </header>
              <NextCrons jobs={overview.jobs} />
            </section>
          )}
        </div>
      </div>
    </>
  )
}
