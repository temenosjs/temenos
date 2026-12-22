// The user dashboard's components, under one roof, and the few that only jobs need.
import {
  CalendarClockIcon,
  CircleAlertIcon,
  CirclePlayIcon,
  Clock3Icon,
  InboxIcon,
  LayersIcon,
  LoaderCircleIcon,
  MailWarningIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Dot, FormDialog, ICONS, Icon, toast } from '../../../user-dashboard/src/components/pieces'
import { Button } from '../../../user-dashboard/src/components/ui/button'
import { plural } from '../../../user-dashboard/src/lib/words'
import { kindOf, perform, STATES } from '../lib/jobs'

Object.assign(ICONS, {
  cron: CalendarClockIcon,
  delayed: Clock3Icon,
  failed: CircleAlertIcon,
  jobs: LayersIcon,
  letter: MailWarningIcon,
  pause: PauseIcon,
  play: PlayIcon,
  refresh: RefreshCwIcon,
  retry: RotateCwIcon,
  running: LoaderCircleIcon,
  start: CirclePlayIcon,
  waiting: InboxIcon,
})

export const State = ({ state }) => <Dot tone={STATES[state].tone}>{STATES[state].label}</Dot>

/** Asks first when something is lost for good; anything else just happens. */
export function useActions() {
  const [asking, setAsking] = useState(null)
  const start = async (what, items, after) => {
    if (what.sure) return setAsking({ what, items, after })
    try {
      await perform(what, items)
      after?.()
    } catch (e) {
      toast(e.message, true)
    }
  }
  const many = asking && asking.items.length > 1
  const dialog = asking && (
    <FormDialog
      title={`${asking.what.name} ${many ? plural(asking.items.length, kindOf(asking.what)) : `this ${kindOf(asking.what)}`}?`}
      submit={`${asking.what.name} ${many ? plural(asking.items.length, kindOf(asking.what)) : kindOf(asking.what)}`}
      danger
      dismiss={asking.what.keep ? (many ? 'Keep them' : asking.what.keep) : undefined}
      onClose={() => setAsking(null)}
      onSubmit={async () => {
        await perform(asking.what, asking.items)
        asking.after?.()
      }}
    >
      <p>
        {!many && (
          <>
            <code>{asking.items[0].job ?? asking.items[0].name}</code>
            <br />
          </>
        )}
        {many ? asking.what.sureMany : asking.what.sure}
      </p>
    </FormDialog>
  )
  return [start, dialog]
}

export const ActionButtons = ({ actions, item, start, after, size = 'xs' }) =>
  actions.map((what) => (
    <Button
      key={what.name}
      size={size}
      className={size === 'xs' ? 'max-[760px]:h-8' : ''}
      onClick={() => start(what, [item], after)}
    >
      <Icon name={what.icon} />
      {what.name}
    </Button>
  ))

export function CopyButton({ text, label }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        } catch {
          toast('Copying is not allowed here. Select the text instead.', true)
        }
      }}
    >
      <Icon name={done ? 'check' : 'copy'} />
    </Button>
  )
}

const Sheet = ({ title, text, label, tone }) => (
  <section className="sheet">
    <header>
      <h2>{title}</h2>
      {text && <CopyButton text={text} label={label} />}
    </header>
    {text ? (
      // it scrolls, so the keyboard must reach it
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box
      <pre className={tone} tabIndex={0}>
        {text}
      </pre>
    ) : (
      <p>Payloads are turned off for this dashboard.</p>
    )}
  </section>
)

/** The error and the payload, of a job or a message. */
export const Contents = ({ item }) => (
  <div>
    {item.error && (
      <Sheet
        title={item.state && item.state !== 'failed' ? 'Error of the last try' : 'Error'}
        text={item.error}
        label="error"
        tone="bad"
      />
    )}
    <Sheet
      title="Payload"
      text={item.hidden ? null : JSON.stringify(item.payload ?? null, null, 2)}
      label="payload"
    />
  </div>
)

export const Facts = ({ facts }) =>
  facts
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => (
      <div key={name}>
        <dt>{name}</dt>
        <dd>{value}</dd>
      </div>
    ))
