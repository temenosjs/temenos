import { Bar, Dot, Empty, Icon, Title } from '../../../user-dashboard/src/components/pieces'
import { Button } from '../../../user-dashboard/src/components/ui/button'
import { Table } from '../../../user-dashboard/src/components/ui/table'
import { Strip, useDay } from '../components/day'
import { firstLine, listOf, runCron, When } from '../lib/jobs'
import { inWords } from '../lib/schedule'

function LastRun({ job }) {
  const last = job.cron.lastRun
  if (!last) return <span className="muted">Not known</span>
  const failed = last.outcome === 'failed'
  return (
    <div className="outcome">
      <Dot tone={failed ? 'bad' : 'ok'}>{failed ? 'Failed' : 'OK'}</Dot>
      {failed && job.inspectable && job.depth?.failed ? (
        <a href={`#${listOf('failed', job.name)}`}>
          <When value={last.at} />
        </a>
      ) : (
        <When value={last.at} />
      )}
      {last.error && <small title={last.error}>{firstLine(last.error)}</small>}
    </div>
  )
}

export function Crons({ overview }) {
  const day = useDay()
  const crons = overview.jobs.filter((j) => j.cron)
  return (
    <>
      <Bar trail={[['General'], ['Crons', 'cron']]} />
      <Title
        total={crons.length}
        lead="What runs by the clock, when it runs next and how the last run went."
      >
        Crons
      </Title>
      {crons.length === 0 ? (
        <Empty title="No crons yet">They appear here once the app uses cron().</Empty>
      ) : (
        <Table className="stack">
          <thead>
            <tr>
              <th>Cron</th>
              <th>Schedule</th>
              <th>Next run</th>
              <th>Last run</th>
              {day && <th>Last 24 hours</th>}
              {overview.canChange && (
                <th>
                  <span className="sr">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {crons.map((j) => {
              const words = inWords(j.cron.expression)
              return (
                <tr key={j.name}>
                  <td data-label="Cron">
                    <span className="name">
                      <Icon name="cron" />
                      <span>{j.name}</span>
                    </span>
                  </td>
                  <td data-label="Schedule">
                    <span className="words">
                      {words && <b>{words}</b>}
                      <code>{j.cron.expression}</code>
                      <small>, {j.cron.timezone ?? 'UTC'}</small>
                    </span>
                  </td>
                  <td data-label="Next run">
                    {j.cron.next ? (
                      <When value={j.cron.next} />
                    ) : (
                      <span className="muted">Never</span>
                    )}
                  </td>
                  <td data-label="Last run">
                    <LastRun job={j} />
                  </td>
                  {day && (
                    <td data-label="Last 24 hours">
                      <Strip day={day} name={j.name} />
                    </td>
                  )}
                  {overview.canChange && (
                    <td className="end">
                      <Button onClick={() => runCron(j.name)}>
                        <Icon name="play" />
                        Run now
                      </Button>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}
    </>
  )
}
