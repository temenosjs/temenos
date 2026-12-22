import { useState } from 'react'
import { FormDialog, Icon, toast } from '../components/pieces'
import { Button } from '../components/ui/button'
import { actionOn, api, at } from '../lib/api'
import { count, plural } from '../lib/words'

// --- several users at once

export function Chosen({ session, users, clear, reload }) {
  const [asking, setAsking] = useState(null)
  const { can } = session
  const others = users.filter((u) => String(u.id) !== session.me.id)
  const n = others.length
  const jobs = {
    'sign-out': [
      'Sign out',
      'signed out',
      (u) => actionOn(u.id)('sign-out'),
      'Every session of theirs ends. They can sign in again.',
    ],
    ban: [
      'Ban',
      'banned',
      (u) => actionOn(u.id)('ban'),
      'They are signed out everywhere and cannot sign in until you lift the ban.',
    ],
    delete: [
      'Delete',
      'deleted',
      (u) => api(at('users', u.id), { method: 'DELETE' }),
      'Their accounts, sessions and sign-in methods are removed. This cannot be undone.',
    ],
  }
  const run = async () => {
    const [, done, work] = jobs[asking]
    let failed = 0
    let last
    // one after another: each is checked by the server on its own
    for (const user of others)
      try {
        await work(user)
      } catch (e) {
        failed++
        last = e
      }
    if (failed < n) toast(`${plural(n - failed, 'user')} ${done}`)
    if (failed > 0) toast(`${plural(failed, 'user')} not ${done}: ${last.message}`, true)
    reload()
  }
  return (
    <>
      <div className="chosen-bar" role="toolbar" aria-label="Selected users">
        <b>{count(users.length)} selected</b>
        {can.revoke && (
          <Button variant="bar" disabled={n === 0} onClick={() => setAsking('sign-out')}>
            <Icon name="out" />
            Sign out
          </Button>
        )}
        {can.ban && (
          <Button variant="bar" disabled={n === 0} onClick={() => setAsking('ban')}>
            <Icon name="ban" />
            Ban
          </Button>
        )}
        {can.delete && (
          <Button variant="bar" disabled={n === 0} onClick={() => setAsking('delete')}>
            <Icon name="trash" />
            Delete
          </Button>
        )}
        <Button
          variant="bar"
          aria-label="Clear the selection"
          title="Clear the selection"
          onClick={clear}
        >
          <Icon name="x" />
        </Button>
      </div>
      {asking && (
        <FormDialog
          title={`${jobs[asking][0]} ${plural(n, 'user')}?`}
          submit={`${jobs[asking][0]} ${plural(n, 'user')}`}
          danger={asking !== 'sign-out'}
          onClose={() => setAsking(null)}
          onSubmit={run}
        >
          <p>{jobs[asking][3]}</p>
          {n < users.length && <p>Your own account is left out.</p>}
        </FormDialog>
      )}
    </>
  )
}
