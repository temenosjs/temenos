import { toast } from '../../../user-dashboard/src/components/pieces'
import { at } from '../../../user-dashboard/src/lib/api'
import { ago, fullDate, plural } from '../../../user-dashboard/src/lib/words'
import { refresh, send } from './live'

/** The states of a job, in the order an operator cares about them. `time` is what a list shows. */
export const STATES = {
  failed: { label: 'Failed', icon: 'failed', tone: 'bad', time: ['Failed', 'finishedAt'] },
  waiting: { label: 'Waiting', icon: 'waiting', tone: '', time: ['Added', 'createdAt'] },
  delayed: { label: 'Delayed', icon: 'delayed', tone: 'warn', time: ['Due', 'runAt'] },
  active: { label: 'Running', icon: 'running', tone: 'run', time: ['Started', 'startedAt'] },
  done: { label: 'Finished', icon: 'done', tone: 'ok', time: ['Finished', 'finishedAt'] },
}

export const NONE = {
  failed: ['No failed jobs', 'A job is here after its last try failed.'],
  waiting: ['Nothing is waiting', 'Every job that was added has been picked up.'],
  delayed: ['Nothing is scheduled', 'Jobs with a delay, and those that wait for their next try.'],
  active: ['Nothing is running', 'Jobs are here while their code runs.'],
  done: ['No finished jobs', 'Not every queue keeps the jobs that went well.'],
}

export const listOf = (state, job) =>
  `/jobs/${state}${job ? `?${new URLSearchParams({ job })}` : ''}`
export const pageOf = (job) => at('job', job.job, job.id)

/** How many jobs of all kinds are in `state`, or undefined when the queue does not tell. */
export function sum(overview, state) {
  const known = overview.jobs.map((j) => j.depth?.[state]).filter((n) => n !== undefined)
  return known.length > 0 ? known.reduce((a, b) => a + b, 0) : undefined
}

export const firstLine = (text) => String(text ?? '').split('\n')[0]

const ref = ({ job, id }) => ({ job, id })

/** What can be done to a job in this state. The next run of a cron belongs to its schedule. */
export function actionsFor(job, overview) {
  if (!overview.canChange) return []
  const cron = overview.jobs.some((j) => j.name === job.job && j.cron)
  return [
    job.state === 'failed' && RETRY,
    job.state === 'delayed' && RUN_NOW,
    job.state === 'failed' && DELETE,
    (job.state === 'waiting' || (job.state === 'delayed' && !(cron && !job.attempts))) && CANCEL,
  ].filter(Boolean)
}

const RETRY = {
  name: 'Retry',
  icon: 'retry',
  path: '/jobs',
  action: 'retry',
  done: 'will run again',
}
const RUN_NOW = { ...RETRY, name: 'Run now', icon: 'play', done: 'will run now' }
const DELETE = {
  name: 'Delete',
  icon: 'trash',
  path: '/jobs',
  action: 'remove',
  done: 'deleted',
  sure: 'It is removed from the queue with its payload. This cannot be undone.',
  sureMany: 'They are removed from the queue with their payloads. This cannot be undone.',
}
const CANCEL = {
  name: 'Cancel',
  icon: 'ban',
  path: '/jobs',
  action: 'remove',
  done: 'cancelled',
  keep: 'Keep it',
  sure: 'It is removed from the queue and never runs. This cannot be undone.',
  sureMany: 'They are removed from the queue and never run. This cannot be undone.',
}
export const MESSAGE_ACTIONS = [
  {
    name: 'Send again',
    icon: 'retry',
    path: '/messages',
    action: 'retry',
    done: 'will be delivered again',
  },
  {
    name: 'Delete',
    icon: 'trash',
    path: '/messages',
    action: 'discard',
    done: 'deleted',
    sure: 'It is never delivered. This cannot be undone.',
    sureMany: 'They are never delivered. This cannot be undone.',
  },
]
export const kindOf = (what) => (what.path === '/jobs' ? 'job' : 'message')

/** Does it, says what came of it and loads the page again. Something may have moved on since it was listed. */
export async function perform(what, items) {
  const messages = what.path === '/messages'
  const { changed, missed } = await send(what.path, {
    action: what.action,
    items: items.map(messages ? ({ source, id }) => ({ source, id }) : ref),
  })
  const kind = kindOf(what)
  const left = `${plural(missed, kind)} had already moved on and ${missed === 1 ? 'was' : 'were'} left alone.`
  if (changed === 0) toast({ title: 'Nothing changed', detail: left }, true)
  else
    toast({
      title: `${plural(changed, kind)} ${what.done}`,
      detail: missed ? left : items.length === 1 ? (items[0].job ?? items[0].name) : undefined,
    })
  refresh()
}

export async function runCron(name) {
  try {
    await send('/cron', { name })
    toast({
      title: 'Cron started',
      detail: name,
      actions: [{ label: 'See what runs', run: () => (location.hash = listOf('active')) }],
    })
    setTimeout(refresh, 800)
  } catch (e) {
    toast(e.message, true)
  }
}

/** "in 5 minutes", "12 seconds ago"; the exact time is in the title. */
export function When({ value }) {
  if (!value) return <span className="muted">Not known</span>
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000)
  const close = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  return (
    <time dateTime={String(value)} title={fullDate(value)}>
      {Math.abs(seconds) < 60 ? close.format(seconds, 'second') : ago(value)}
    </time>
  )
}

export const exactly = (value) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

export function lasted(from, to) {
  const ms = new Date(to).getTime() - new Date(from).getTime()
  if (ms < 1000) return `${Math.max(0, ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} seconds`
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return plural(minutes, 'minute')
  if (minutes < 2880) return plural(Math.round(minutes / 60), 'hour')
  return plural(Math.round(minutes / 1440), 'day')
}
