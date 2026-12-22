import { Bar, Dot, Failed, Icon, Skeleton } from '../../../user-dashboard/src/components/pieces'
import { Button } from '../../../user-dashboard/src/components/ui/button'
import { Table } from '../../../user-dashboard/src/components/ui/table'
import { count, plural } from '../../../user-dashboard/src/lib/words'
import { dayOf, rateOf, Strip, Timeline, useDay } from '../components/day'
import { ActionButtons, useActions } from '../components/shared'
import { actionsFor, firstLine, listOf, STATES, sum, When } from '../lib/jobs'
import { useLive } from '../lib/live'
import { inWords } from '../lib/schedule'

const LOOKED = 100

/** The one sentence someone opens this page for. */
function Verdict({ overview }) {
  const failed = sum(overview, 'failed') ?? 0
  const parts = [
    failed > 0 && plural(failed, 'failed job'),
    overview.failedMessages > 0 && plural(overview.failedMessages, 'failed message'),
  ].filter(Boolean)
  const calm = parts.length === 0
  return (
    <div className="who verdict">
      <span className={`glyph ${calm ? 'ok' : 'bad'}`}>
        <Icon name={calm ? 'done' : 'failed'} />
      </span>
      <div>
        <h1>{calm ? 'All is well' : parts.join(' and ')}</h1>
        <p>
          {calm
            ? 'Nothing failed. The app keeps up with its background work.'
            : 'They stay here until you run them again or delete them.'}
        </p>
      </div>
    </div>
  )
}

const Figure = ({ label, value, tone, href }) => {
  const inside = (
    <>
      <span>{label}</span>
      <b className={value === 0 || value === undefined ? 'none' : tone}>
        {value === undefined ? 'Not known' : typeof value === 'number' ? count(value) : value}
      </b>
    </>
  )
  return href ? <a href={`#${href}`}>{inside}</a> : <div>{inside}</div>
}

function Pulse({ overview, day, lists }) {
  const total = day && dayOf(day).total
  return (
    <section className="panel">
      <div className="figures">
        {total && (
          <div>
            <h2>Last 24 hours</h2>
            <div>
              <Figure label="Went well" value={rateOf(total) ?? 'No runs'} />
              <Figure label="Finished" value={total.done} />
              <Figure label="Failed" value={total.failed} tone="bad" />
            </div>
          </div>
        )}
        <div>
          <h2>In the queue now</h2>
          <div>
            {['active', 'waiting', 'delayed'].map((state) => (
              <Figure
                key={state}
                label={STATES[state].label}
                value={sum(overview, state)}
                href={lists ? listOf(state) : undefined}
              />
            ))}
          </div>
        </div>
      </div>
      {day && <Timeline day={day} />}
    </section>
  )
}

/** The same failure said with other ids and numbers is one problem. */
const alike = (text) =>
  firstLine(text)
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '#')
    .replace(/\d+/g, '#')

function problemsOf(jobs) {
  const found = new Map()
  for (const j of jobs) {
    const key = `${j.job}\n${alike(j.error)}`
    const problem = found.get(key) ?? { key, name: j.job, error: firstLine(j.error), jobs: [] }
    problem.jobs.push(j)
    found.set(key, problem)
  }
  return [...found.values()].sort((a, b) => b.jobs.length - a.jobs.length)
}

/** Failed jobs by what went wrong, the most common first, each to be run again in one go. */
function Problems({ overview }) {
  const [start, dialog] = useActions()
  const { data, error, reload } = useLive(`/jobs?state=failed&limit=${LOOKED}`)
  if (error && !data) return <Failed error={error} retry={reload} />
  if (!data) return <Skeleton rows={4} />
  const problems = problemsOf(data.jobs)
  const messages = overview.failedMessages
  if (problems.length === 0 && messages === 0)
    return (
      <p className="calm framed">
        <Icon name="done" />
        Nothing to fix
      </p>
    )
  return (
    <>
      <ul className="problems framed">
        {problems.slice(0, 6).map(({ key, name, error, jobs }) => (
          <li key={key}>
            <span className="times">{count(jobs.length)}</span>
            <a href={`#/jobs/failed?${new URLSearchParams({ job: name })}`}>
              <b title={error}>{error || 'No error was kept'}</b>
              <small>
                {name}, <When value={jobs[0].finishedAt} />
              </small>
            </a>
            <span className="do">
              <ActionButtons
                actions={actionsFor(jobs[0], overview)
                  .filter((what) => !what.sure)
                  .map((what) =>
                    jobs.length > 1 ? { ...what, name: `Retry all ${count(jobs.length)}` } : what,
                  )}
                item={jobs[0]}
                start={(what) => start(what, jobs)}
              />
            </span>
          </li>
        ))}
        {messages > 0 && (
          <li>
            <span className="times">{count(messages)}</span>
            <a href="#/messages">
              <b>A listener gave up on {plural(messages, 'message')}</b>
              <small>Fix the listener, then send them again</small>
            </a>
            <span className="do">
              <Button size="xs" asChild>
                <a href="#/messages">Look</a>
              </Button>
            </span>
          </li>
        )}
      </ul>
      {(data.more || problems.length > 6) && (
        <p className="muted note">
          {data.more && `Made from the latest ${LOOKED} failed jobs. `}
          <a href={`#${listOf('failed')}`}>See all failed jobs</a>
        </p>
      )}
      {dialog}
    </>
  )
}

function NextCrons({ jobs }) {
  const next = jobs
    .filter((j) => j.cron?.next)
    .sort((a, b) => new Date(a.cron.next) - new Date(b.cron.next))
    .slice(0, 5)
  return (
    <ul className="events framed">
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

const NOW = ['active', 'waiting', 'delayed', 'failed']

const Amount = ({ state, n }) => (
  <Dot tone={STATES[state].tone}>
    {count(n)} {STATES[state].label.toLowerCase()}
  </Dot>
)

/** What this job has in the queue, said only where there is something. */
function InQueue({ job }) {
  if (!job.depth) return <span className="muted">Not known</span>
  const some = NOW.filter((state) => job.depth[state] > 0)
  if (some.length === 0) return <span className="muted">Empty</span>
  return (
    <span className="tags">
      {some.map((state) =>
        job.inspectable ? (
          <a key={state} href={`#${listOf(state, job.name)}`}>
            <Amount state={state} n={job.depth[state]} />
          </a>
        ) : (
          <Amount key={state} state={state} n={job.depth[state]} />
        ),
      )}
    </span>
  )
}

function Kinds({ jobs, day }) {
  const rows = jobs.map((j) => ({ ...j, total: day && dayOf(day, j.name).total }))
  // what is in trouble first, then what is busy
  rows.sort(
    (a, b) =>
      (b.depth?.failed ?? 0) - (a.depth?.failed ?? 0) ||
      (b.total?.done ?? 0) - (a.total?.done ?? 0) ||
      a.name.localeCompare(b.name),
  )
  return (
    <Table className="stack kinds">
      <thead>
        <tr>
          <th>Job</th>
          {day && <th>Last 24 hours</th>}
          {day && <th className="num">Finished</th>}
          {day && <th className="num">Went well</th>}
          <th>In the queue</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((j) => (
          <tr key={j.name}>
            <td data-label="Job">
              <span className="name">
                <Icon name={j.cron ? 'cron' : 'jobs'} />
                <span>{j.name}</span>
              </span>
            </td>
            {day && (
              <td data-label="Last 24 hours">
                <Strip day={day} name={j.name} />
              </td>
            )}
            {day && (
              <td data-label="Finished" className="num">
                {count(j.total.done)}
              </td>
            )}
            {day && (
              <td data-label="Went well" className="num">
                {rateOf(j.total) ?? <span className="muted">No runs</span>}
              </td>
            )}
            <td data-label="In the queue">
              <InQueue job={j} />
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  )
}

export function Overview({ overview }) {
  const day = useDay()
  const lists = overview.jobs.some((j) => j.inspectable)
  const crons = overview.jobs.some((j) => j.cron?.next)
  return (
    <>
      <Bar trail={[['General'], ['Overview', 'overview']]} />
      <Verdict overview={overview} />
      <Pulse overview={overview} day={day} lists={lists} />
      {overview.jobs.some((j) => !j.inspectable) && (
        <p className="muted note">
          This queue does not let anyone list its jobs, so there are only counts here.
        </p>
      )}
      {(lists || crons) && (
        <div className={lists && crons ? 'split' : 'split alone'}>
          {lists && (
            <section>
              <header className="bar">
                <h2>What needs fixing</h2>
              </header>
              <Problems overview={overview} />
            </section>
          )}
          {crons && (
            <section>
              <header className="bar">
                <h2>Next crons</h2>
                <a href="#/crons">See all</a>
              </header>
              <NextCrons jobs={overview.jobs} />
            </section>
          )}
        </div>
      )}
      <section className="every">
        <header className="bar">
          <h2>Every job</h2>
        </header>
        {overview.jobs.length === 0 ? (
          <p className="calm framed">
            Jobs and crons appear here once the app uses job() or cron().
          </p>
        ) : (
          <Kinds jobs={overview.jobs} day={day} />
        )}
      </section>
    </>
  )
}
