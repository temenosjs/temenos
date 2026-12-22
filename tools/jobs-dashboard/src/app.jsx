// The page of the job dashboard. `bun run build:ui` turns it into the files the plugin serves.
import '../../user-dashboard/src/lib/nonce'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import './components/shared'
import { Empty, Failed, Icon, onSidebar } from '../../user-dashboard/src/components/pieces'
import { Button } from '../../user-dashboard/src/components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../user-dashboard/src/components/ui/command'
import { go, useRoute } from '../../user-dashboard/src/lib/route'
import { useStored } from '../../user-dashboard/src/lib/stored'
import { useTheme } from '../../user-dashboard/src/lib/theme'
import { count } from '../../user-dashboard/src/lib/words'
import { listOf, runCron, STATES, sum } from './lib/jobs'
import { keepLive, refresh, setLive, useLive } from './lib/live'
import { Crons } from './pages/crons'
import { JobPage } from './pages/job'
import { Board, Jobs } from './pages/jobs'
import { Messages } from './pages/messages'
import { Overview } from './pages/overview'

const GUIDE = 'https://temenosjs.github.io/temenos/guides/jobs-dashboard'

/** Quick actions: pages, crons to run and the lists of one job, all from the keyboard. */
function Palette({ overview, pages, actions, onClose }) {
  const open = (run) => () => {
    onClose()
    run()
  }
  const lists = overview.jobs
    .filter((j) => j.inspectable)
    .map((j) => [j, Object.keys(STATES).find((s) => j.depth?.[s]) ?? 'done'])
  const crons = overview.canChange ? overview.jobs.filter((j) => j.cron) : []
  return (
    <CommandDialog title="Quick actions" onClose={onClose} loop>
      <CommandInput placeholder="Find a page, a job or an action" />
      <CommandList>
        <CommandEmpty>Nothing matches</CommandEmpty>
        <CommandGroup heading="Pages">
          {pages.map(([path, label, icon]) => (
            <CommandItem key={path} value={`Page ${label}`} onSelect={open(() => go(path))}>
              <Icon name={icon} />
              {label}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Actions">
          {actions.map((a) => (
            <CommandItem key={a.label} value={a.label} onSelect={open(a.run)}>
              <Icon name={a.icon} />
              {a.label}
            </CommandItem>
          ))}
          {crons.map((j) => (
            <CommandItem
              key={j.name}
              value={`Run ${j.name} now`}
              onSelect={open(() => runCron(j.name))}
            >
              <Icon name="play" />
              Run {j.name} now
            </CommandItem>
          ))}
        </CommandGroup>
        {lists.length > 0 && (
          <CommandGroup heading="Jobs">
            {lists.map(([j, state]) => (
              <CommandItem
                key={j.name}
                value={`Job ${j.name}`}
                onSelect={open(() => go('/board', { job: j.name }))}
              >
                <Icon name="jobs" />
                <span>{j.name}</span>
                {j.depth?.[state] > 0 && (
                  <small>
                    {count(j.depth[state])} {STATES[state].label.toLowerCase()}
                  </small>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  )
}

const Tally = ({ n, bad }) =>
  n > 0 ? <span className={bad ? 'tally bad' : 'tally'}>{count(n)}</span> : null

function App() {
  const { data: overview, error, reload } = useLive('/overview')
  const [finding, setFinding] = useState(false)
  const [folded, setFolded] = useStored('temenos-jobs-sidebar', false)
  const [live, keepUp] = useStored('temenos-jobs-live', true)
  const [drawer, setDrawer] = useState(false)
  const [nextTheme, switchTheme] = useTheme()
  const { parts, query } = useRoute()
  const ready = overview !== null
  useEffect(() => keepLive(), [])
  useEffect(() => setLive(live), [live])
  useEffect(() => {
    if (!ready) return
    const keys = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setFinding((f) => !f)
      } else if (
        e.key === '/' &&
        !e.target.closest('input, textarea, [role="dialog"], [role="menu"], [role="listbox"]')
      ) {
        e.preventDefault()
        search()
      } else if (e.key === 'Escape') setDrawer(false)
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [ready])
  useEffect(() => setDrawer(false), [parts.join('/')])
  onSidebar(() =>
    matchMedia('(max-width: 860px)').matches ? setDrawer(!drawer) : setFolded(!folded),
  )
  const failed = overview ? (sum(overview, 'failed') ?? 0) + overview.failedMessages : 0
  useEffect(() => {
    document.title = failed > 0 ? `(${count(failed)}) Jobs` : 'Jobs'
  }, [failed])
  if (!overview)
    return error ? (
      <main className="gate">
        <Failed error={error} retry={reload} />
      </main>
    ) : null

  const search = () => {
    const field = document.getElementById('find')
    field ? field.focus() : setFinding(true)
  }
  const lists = overview.jobs.some((j) => j.inspectable)
  const general = [
    ['/', 'Overview', 'overview'],
    ['/crons', 'Crons', 'cron', overview.jobs.filter((j) => j.cron).length],
    ['/messages', 'Failed messages', 'letter', overview.failedMessages, true],
  ]
  const states = lists
    ? [
        ...Object.entries(STATES).map(([state, { label, icon }]) => [
          listOf(state),
          label,
          icon,
          sum(overview, state),
          state === 'failed',
        ]),
        ['/board', 'Board', 'board'],
      ]
    : []
  const [first = '', second, third] = parts
  const here = first === 'jobs' ? `/jobs/${second}` : `/${first}`
  const actions = [
    { label: 'Refresh now', icon: 'refresh', run: refresh },
    {
      label: live ? 'Stop refreshing by itself' : 'Refresh by itself again',
      icon: live ? 'pause' : 'play',
      run: () => keepUp(!live),
    },
    {
      label: `Use the ${nextTheme} theme`,
      icon: nextTheme === 'dark' ? 'moon' : 'sun',
      run: switchTheme,
    },
  ]
  const screen = () => {
    if (first === 'crons') return <Crons overview={overview} />
    if (first === 'messages') return <Messages overview={overview} query={query} />
    if (lists && first === 'board') return <Board overview={overview} query={query} />
    if (lists && first === 'jobs' && Object.hasOwn(STATES, second))
      return <Jobs key={second} state={second} overview={overview} query={query} />
    if (lists && first === 'job' && third)
      return <JobPage key={third} name={second} id={third} overview={overview} />
    if (first)
      return (
        <Empty title="There is no such page">
          <a href="#/">Go to the overview</a>
        </Empty>
      )
    return <Overview overview={overview} />
  }
  const apple = /Mac|iPhone|iPad/.test(navigator.platform)
  const link = ([path, label, icon, n, bad]) => (
    <a key={path} href={`#${path}`} aria-current={here === path ? 'page' : null}>
      <Icon name={icon} />
      <span>{label}</span>
      <Tally n={n} bad={bad} />
    </a>
  )
  return (
    <>
      <div className={`shell${folded ? ' folded' : ''}${drawer ? ' drawer' : ''}`}>
        <button
          type="button"
          className="shade-page"
          aria-label="Close the menu"
          onClick={() => setDrawer(false)}
        />
        <aside>
          <div className="brand">
            <a className="name px-1.5 hover:no-underline" href="#/">
              <span className="mark">
                <Icon name="jobs" />
              </span>
              <b>Jobs</b>
            </a>
            <Button size="icon" aria-label="Refresh now" title="Refresh now" onClick={refresh}>
              <Icon name="refresh" />
            </Button>
          </div>
          <div className="quick">
            <Button className="h-[30px] px-2" onClick={() => setFinding(true)}>
              <Icon name="zap" />
              <span>Quick actions</span>
              <kbd>{apple ? '⌘K' : 'Ctrl K'}</kbd>
            </Button>
            <Button className="h-[30px] px-2" aria-label="Search" title="Search" onClick={search}>
              <Icon name="search" />
              <kbd>/</kbd>
            </Button>
          </div>
          <nav aria-label="Dashboard">
            <p>General</p>
            {general.map(link)}
            <a href={GUIDE} target="_blank" rel="noreferrer">
              <Icon name="book" />
              <span>Documentation</span>
            </a>
            {lists && <p>Jobs</p>}
            {states.map(link)}
          </nav>
          <div className="me">
            <span
              className={`pulse${error ? ' lost' : live ? '' : ' off'}`}
              role="status"
              title={
                error?.message ??
                (live ? 'It refreshes every 10 seconds' : 'It refreshes when you ask')
              }
            >
              {error ? 'Not up to date' : live ? 'Live' : 'Paused'}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={live ? 'Stop refreshing by itself' : 'Refresh by itself again'}
              title={live ? 'Stop refreshing by itself' : 'Refresh by itself again'}
              onClick={() => keepUp(!live)}
            >
              <Icon name={live ? 'pause' : 'play'} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Use the ${nextTheme} theme`}
              title={`Use the ${nextTheme} theme`}
              onClick={switchTheme}
            >
              <Icon name={nextTheme === 'dark' ? 'moon' : 'sun'} />
            </Button>
          </div>
        </aside>
        <main>
          {error && (
            <p className="notice bad late mt-3" role="alert">
              What you see may be old: {error.message}
            </p>
          )}
          {screen()}
        </main>
      </div>
      {finding && (
        <Palette
          overview={overview}
          pages={[...general, ...states]}
          actions={actions}
          onClose={() => setFinding(false)}
        />
      )}
    </>
  )
}

createRoot(document.getElementById('root')).render(
  <>
    <App />
    <Toaster position="bottom-right" expand gap={8} offset={20} mobileOffset={16} />
  </>,
)
