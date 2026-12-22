import {
  Bar,
  Copy,
  Empty,
  Failed,
  Icon,
  Skeleton,
} from '../../../user-dashboard/src/components/pieces'
import { go } from '../../../user-dashboard/src/lib/route'
import { cn } from '../../../user-dashboard/src/lib/utils'
import { Strip, useDay } from '../components/day'
import { ActionButtons, Contents, Facts, State, useActions } from '../components/shared'
import { actionsFor, exactly, lasted, listOf, STATES } from '../lib/jobs'
import { useLive } from '../lib/live'

/** What happened to it, oldest first. */
function stepsOf(j) {
  const over = ['failed', 'done'].includes(j.state)
  return [
    ['Added', j.createdAt],
    j.state === 'delayed' && [
      j.attempts > 0 ? 'Next try' : 'Due',
      j.runAt,
      j.attempts > 0 ? 'the last one failed' : undefined,
      'run',
    ],
    j.startedAt &&
      j.state !== 'waiting' && [
        j.attempts > 1 ? `Try ${j.attempts} started` : 'Started',
        j.startedAt,
        j.state === 'active' ? 'still running' : undefined,
        j.state === 'active' ? 'run' : '',
      ],
    over &&
      j.finishedAt && [
        STATES[j.state].label,
        j.finishedAt,
        j.startedAt ? `after ${lasted(j.startedAt, j.finishedAt)}` : undefined,
        j.state === 'failed' ? 'bad' : 'ok',
      ],
  ]
    .filter((step) => step?.[1])
    .sort((a, b) => new Date(a[1]) - new Date(b[1]))
}

export function JobPage({ name, id, overview }) {
  const { data: j, error, reload } = useLive(`/job?${new URLSearchParams({ job: name, id })}`)
  const day = useDay()
  const [start, dialog] = useActions()
  const trail = (state) => [
    ['Jobs'],
    state && [STATES[state].label, STATES[state].icon, listOf(state)],
    [name],
  ]
  if (error?.status === 404)
    return (
      <>
        <Bar trail={trail(j?.state).filter(Boolean)} />
        <Empty title="This job is gone">
          It was deleted, or it finished and the queue did not keep it.
        </Empty>
      </>
    )
  if (error && !j) return <Failed error={error} retry={reload} />
  if (!j) return <Skeleton rows={8} />
  return (
    <>
      <Bar trail={trail(j.state).filter(Boolean)} />
      <div className="who">
        <span className={cn('glyph', j.state === 'failed' && 'bad')}>
          <Icon name={STATES[j.state].icon} />
        </span>
        <div>
          <h1>{j.job}</h1>
          <p>{j.key ?? j.id}</p>
          <div className="tags">
            <State state={j.state} />
          </div>
        </div>
        <div className="actions">
          <ActionButtons
            actions={actionsFor(j, overview)}
            item={j}
            start={(what, items) =>
              start(what, items, what.action === 'remove' ? () => go(listOf(j.state)) : undefined)
            }
            size="default"
          />
        </div>
      </div>
      <div className="profile">
        <Contents item={j} />
        <div className="grid content-start gap-7">
          <ol className="steps">
            {stepsOf(j).map(([label, at, detail, tone]) => (
              <li key={label} className={tone}>
                <b>{label}</b>
                <time dateTime={at}>{exactly(at)}</time>
                {detail && <small>{detail}</small>}
              </li>
            ))}
          </ol>
          <dl className="facts">
            <Facts
              facts={[
                [
                  `Every ${j.job}, last 24 hours`,
                  day && <Strip key="day" day={day} name={j.job} />,
                ],
                ['Tries', j.maxAttempts ? `${j.attempts} of ${j.maxAttempts}` : j.attempts],
                ['Tenant', j.tenantId],
                ['Key', j.key && <Copy text={j.key} label="key" />],
                ['ID', <Copy key="id" text={j.id} label="ID" />],
              ]}
            />
          </dl>
        </div>
      </div>
      {dialog}
    </>
  )
}
