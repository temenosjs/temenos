import { useEffect, useMemo, useState } from 'react'
import {
  Bar,
  Empty,
  Failed,
  Icon,
  SearchBox,
  Skeleton,
  Title,
} from '../../../user-dashboard/src/components/pieces'
import { Button } from '../../../user-dashboard/src/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../user-dashboard/src/components/ui/dropdown-menu'
import { go } from '../../../user-dashboard/src/lib/route'
import { useStored } from '../../../user-dashboard/src/lib/stored'
import { cn } from '../../../user-dashboard/src/lib/utils'
import { count } from '../../../user-dashboard/src/lib/words'
import { boxes, Listing, Pages, TableMenus, useListing } from '../components/listing'
import { ActionButtons, useActions } from '../components/shared'
import { actionsFor, firstLine, NONE, pageOf, STATES, sum, When } from '../lib/jobs'
import { useLive } from '../lib/live'

const NOTHING = []
const idOf = (j) => `${j.job}/${j.id}`
/** The server takes no higher offset. */
const FURTHEST = 10_000

const Why = ({ text }) =>
  text ? <span title={text}>{firstLine(text)}</span> : <span className="muted">None</span>

function useColumns(state, overview, start) {
  return useMemo(() => {
    const [timeLabel, timeField] = STATES[state].time
    const actions = (j) => actionsFor(j, overview)
    const changes = overview.canChange && !['active', 'done'].includes(state)
    return [
      changes && boxes((j) => `${j.job} ${j.key ?? j.id}`),
      {
        id: 'name',
        header: 'Job',
        enableHiding: false,
        meta: { className: 'first' },
        cell: ({ row: { original: j } }) => (
          <a className="name" href={`#${pageOf(j)}`}>
            {j.job}
          </a>
        ),
      },
      {
        id: 'key',
        header: 'Key or ID',
        meta: { icon: 'number', className: 'id', label: 'Key or ID' },
        cell: ({ row: { original: j } }) => <code title={j.key ?? j.id}>{j.key ?? j.id}</code>,
      },
      ['failed', 'delayed'].includes(state) && {
        id: 'error',
        header: 'Error',
        meta: { icon: 'alert', className: 'why', label: 'Error' },
        cell: ({ row }) => <Why text={row.original.error} />,
      },
      {
        id: 'time',
        header: timeLabel,
        meta: { icon: 'calendar', label: timeLabel },
        cell: ({ row }) => <When value={row.original[timeField]} />,
      },
      {
        id: 'tries',
        header: 'Tries',
        meta: { icon: 'retry', label: 'Tries' },
        cell: ({ row: { original: j } }) =>
          j.maxAttempts ? `${count(j.attempts)} of ${count(j.maxAttempts)}` : count(j.attempts),
      },
      {
        id: 'tenant',
        header: 'Tenant',
        meta: { icon: 'building', label: 'Tenant', extra: true },
        cell: ({ row }) => row.original.tenantId ?? <span className="muted">None</span>,
      },
      timeField !== 'createdAt' && {
        id: 'added',
        header: 'Added',
        meta: { icon: 'plus', label: 'Added', extra: true },
        cell: ({ row }) => <When value={row.original.createdAt} />,
      },
      changes && {
        id: 'actions',
        header: 'Actions',
        enableHiding: false,
        enableResizing: false,
        meta: { icon: 'actions', className: 'do' },
        cell: ({ row }) => (
          <ActionButtons actions={actions(row.original)} item={row.original} start={start} />
        ),
      },
    ].filter(Boolean)
  }, [state, overview.canChange, overview.jobs.length])
}

/** Which kind of job. The other choices of a list are its state, in the sidebar, and the search. */
function KindFilter({ jobs, value, pick }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          className={cn(
            'h-7 rounded-full text-muted-foreground',
            value && 'border-input bg-accent text-foreground',
          )}
        >
          <Icon name="jobs" />
          {value ? (
            <span>
              Job: <b>{value}</b>
            </span>
          ) : (
            'Job'
          )}
          <Icon name="down" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {jobs.map((j) => (
          <DropdownMenuItem
            key={j.name}
            className="justify-between"
            aria-current={j.name === value ? 'true' : undefined}
            onSelect={() => pick(j.name === value ? '' : j.name)}
          >
            {j.name}
            {j.name === value && <Icon name="check" />}
          </DropdownMenuItem>
        ))}
        {value && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-muted-foreground" onSelect={() => pick('')}>
              Clear
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Waits a moment while someone types; `query` holds what is searched for. */
export function useSearch(query, change) {
  const asked = query.get('search') ?? ''
  const [text, setText] = useState(asked)
  useEffect(() => setText(asked), [asked])
  useEffect(() => {
    if (text === asked) return
    const timer = setTimeout(() => change({ search: text }), 300)
    return () => clearTimeout(timer)
  }, [text])
  return [text, setText]
}

const Views = ({ view, pick }) => (
  <fieldset className="views" aria-label="View">
    {[
      ['table', 'Table'],
      ['board', 'Board'],
    ].map(([v, label]) => (
      <Button key={v} variant="ghost" aria-pressed={v === view} onClick={() => pick(v)}>
        <Icon name={v} />
        {label}
      </Button>
    ))}
  </fieldset>
)

/** The jobs in one state. */
export function Jobs({ state, overview, query }) {
  const [size, setSize] = useStored('temenos-jobs-rows', 25)
  const [dense, setDense] = useStored('temenos-jobs-dense', true)
  const [start, dialog] = useActions()
  const kind = query.get('job') ?? ''
  const search = query.get('search') ?? ''
  const page = Math.max(1, Number.parseInt(query.get('page') ?? '1', 10) || 1)
  const offset = Math.min(FURTHEST, (page - 1) * size)
  const change = (values) => {
    const next = new URLSearchParams(query)
    next.delete('page')
    for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k)
    go(`/jobs/${state}`, next)
  }
  const [text, setText] = useSearch(query, change)
  const asked = new URLSearchParams({ state, offset, limit: size })
  if (kind) asked.set('job', kind)
  if (search) asked.set('search', search)
  const { data, error, loading, reload } = useLive(`/jobs?${asked}`)
  const jobs = data?.jobs ?? NOTHING
  const columns = useColumns(state, overview, start)
  const table = useListing({ name: `columns-${state}`, columns, rows: jobs, getRowId: idOf })
  // a selection is about the rows on the screen
  useEffect(() => table.resetRowSelection(true), [String(query)])
  // the last page may be gone after a retry
  useEffect(() => {
    if (data && jobs.length === 0 && page > 1 && !loading) change({})
  }, [data])

  // the counts of a queue may be a moment old: what was just listed is right
  const reached = offset + jobs.length
  const counted = kind
    ? overview.jobs.find((j) => j.name === kind)?.depth?.[state]
    : sum(overview, state)
  const total = !data
    ? undefined
    : !data.more
      ? reached
      : search || counted === undefined
        ? undefined
        : Math.min(FURTHEST, Math.max(counted, reached + 1))

  const { label, icon } = STATES[state]
  const bulk = jobs.length > 0 ? shared(jobs, overview) : []
  const content = () => {
    if (error && !data) return <Failed error={error} retry={reload} />
    if (!data) return <Skeleton rows={12} />
    if (jobs.length === 0) {
      if (search || kind)
        return (
          <Empty title="No job matches">
            {data.searched
              ? `The first ${count(data.searched)} ${label.toLowerCase()} jobs were searched. Pick a job to narrow it down.`
              : 'Try another search, or clear the filter.'}
          </Empty>
        )
      return <Empty title={NONE[state][0]}>{NONE[state][1]}</Empty>
    }
    return (
      <>
        <Listing
          table={table}
          rows={jobs}
          getRowId={idOf}
          loading={loading}
          dense={dense}
          onOpen={(id) => go(pageOf(jobs.find((j) => idOf(j) === id)))}
          actions={bulk}
          start={start}
        />
        {data.searched && (
          <p className="muted note">
            The first {count(data.searched)} jobs were searched. Pick a job to narrow it down.
          </p>
        )}
        <Pages
          total={total}
          page={page}
          size={size}
          shown={jobs.length}
          more={data.more}
          onSize={(n) => {
            setSize(n)
            change({})
          }}
          onPage={(n) => {
            const next = new URLSearchParams(query)
            next.set('page', n)
            go(`/jobs/${state}`, next)
          }}
        />
      </>
    )
  }
  return (
    <>
      <Bar trail={[['Jobs'], [label, icon]]} />
      <Title total={search ? undefined : total} lead={LEADS[state]}>
        {label} jobs
      </Title>
      <div className="tools">
        <Views
          view="table"
          pick={(v) => v === 'board' && go('/board', kind ? { job: kind } : undefined)}
        />
        <SearchBox
          label={`Search ${label.toLowerCase()} jobs`}
          placeholder="Search"
          title="Name, ID, key, tenant, error or payload"
          value={text}
          onChange={setText}
        />
        <TableMenus table={table} dense={dense} setDense={setDense} />
      </div>
      <div className="chips">
        <KindFilter jobs={overview.jobs} value={kind} pick={(job) => change({ job })} />
        {(kind || search) && (
          <Button variant="ghost" onClick={() => go(`/jobs/${state}`)}>
            Clear all
          </Button>
        )}
      </div>
      {content()}
      {dialog}
    </>
  )
}

const LEADS = {
  failed: 'Every try failed. Find out why, fix it, then run them again.',
  waiting: 'Ready to run as soon as there is room.',
  delayed: 'They run later: after a delay, on a schedule, or for another try.',
  active: 'Their code is running right now.',
  done: 'The latest jobs that went well, as long as the queue keeps them.',
}

/** What can be done to every one of these jobs. */
function shared(jobs, overview) {
  const [first, ...rest] = jobs.map((j) => actionsFor(j, overview))
  const common = first.filter((a) => rest.every((others) => others.includes(a)))
  // the runs a cron planned cannot be cancelled; the server leaves alone what it must
  return common
}

// --- every state side by side

function Lane({ state, kind, overview, start }) {
  const asked = new URLSearchParams({ state, limit: 20 })
  if (kind) asked.set('job', kind)
  const { data, error } = useLive(`/jobs?${asked}`)
  const { label, time } = STATES[state]
  const counted = kind
    ? overview.jobs.find((j) => j.name === kind)?.depth?.[state]
    : sum(overview, state)
  const jobs = data?.jobs ?? NOTHING
  const list = `/jobs/${state}${kind ? `?${new URLSearchParams({ job: kind })}` : ''}`
  return (
    <section className="lane">
      <h2>
        {label}
        {data && (
          <span>
            {data.more ? (counted === undefined ? `${jobs.length}+` : count(counted)) : jobs.length}
          </span>
        )}
      </h2>
      {error && !data ? (
        <p className="calm">{error.message}</p>
      ) : !data ? (
        <Skeleton rows={3} />
      ) : jobs.length === 0 ? (
        <p className="calm">{NONE[state][0]}</p>
      ) : (
        <ul>
          {jobs.map((j) => (
            <li key={idOf(j)}>
              <a href={`#${pageOf(j)}`}>
                <span>
                  <b>{j.job}</b>
                  {j.error && (
                    <small className="why" title={j.error}>
                      {firstLine(j.error)}
                    </small>
                  )}
                  <small>
                    <When value={j[time[1]]} />
                    {j.key && `, ${j.key}`}
                  </small>
                </span>
              </a>
              {actionsFor(j, overview)
                .filter((what) => !what.sure)
                .map((what) => (
                  <Button
                    key={what.name}
                    size="icon-sm"
                    aria-label={`${what.name}: ${j.job}`}
                    title={what.name}
                    onClick={() => start(what, [j])}
                  >
                    <Icon name={what.icon} />
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {data?.more && (
        <a className="more" href={`#${list}`}>
          See all
        </a>
      )}
    </section>
  )
}

export function Board({ overview, query }) {
  const [start, dialog] = useActions()
  const kind = query.get('job') ?? ''
  return (
    <>
      <Bar trail={[['Jobs'], ['Board', 'board']]} />
      <Title lead="Every job, side by side by what it is doing.">All jobs</Title>
      <div className="tools">
        <Views
          view="board"
          pick={(v) => v === 'table' && go('/jobs/failed', kind ? { job: kind } : undefined)}
        />
      </div>
      <div className="chips">
        <KindFilter
          jobs={overview.jobs}
          value={kind}
          pick={(job) => go('/board', job ? { job } : undefined)}
        />
      </div>
      <div className="board lanes">
        {Object.keys(STATES).map((state) => (
          <Lane key={state} state={state} kind={kind} overview={overview} start={start} />
        ))}
      </div>
      {dialog}
    </>
  )
}
