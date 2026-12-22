import { useState } from 'react'
import { FieldInput, PasswordField } from '../components/fields'
import {
  Avatar,
  Bar,
  Choice,
  Copy,
  Empty,
  Failed,
  FormDialog,
  Icon,
  Skeleton,
  Status,
  toast,
} from '../components/pieces'
import { MethodMark } from '../components/provider'
import { Rows } from '../components/rows'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Input } from '../components/ui/input'
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group'
import { actionOn, api, at, call, save, useApi } from '../lib/api'
import { go } from '../lib/route'
import { count, device, fullDate, rolesOf, shortDate, Value, When } from '../lib/words'
import { updated } from './edit'

function Profile({ session, user, reload }) {
  const [draft, setDraft] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  // switches last, so the text fields line up
  const editable = session.fields
    .filter((f) => f.edit)
    .sort((a, b) => (a.type === 'boolean') - (b.type === 'boolean'))
  const fixed = session.fields.filter(
    (f) => !f.edit && !['role', 'banned', 'banReason', 'banExpires'].includes(f.name),
  )
  const changed = Object.keys(draft).length > 0
  const save = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api(at('users', user.id), { method: 'PATCH', body: draft })
      updated(user, draft, null, reload)
      setDraft({})
      reload()
    } catch (e) {
      setError(e)
      const field = e.field && document.getElementById(`field-${e.field}`)
      field?.focus()
    }
    setBusy(false)
  }
  const set = (field) => (value) => {
    const next = { ...draft, [field.name]: value }
    if (JSON.stringify(value) === JSON.stringify(user[field.name] ?? null)) delete next[field.name]
    setDraft(next)
  }
  const label = (name) => session.fields.find((f) => f.name === name)?.label
  return (
    <div className="profile">
      <form onSubmit={save} key={JSON.stringify(user)}>
        <div className="fields two">
          {editable.map((f) => (
            <FieldInput
              key={f.name}
              field={f}
              disabled={!session.can[f.edit]}
              value={f.name in draft ? draft[f.name] : user[f.name]}
              onChange={set(f)}
            />
          ))}
        </div>
        {error && (
          <p className="problem" role="alert">
            {error.field ? `${label(error.field)}: ` : ''}
            {error.message}
          </p>
        )}
        {session.can.update && (
          <footer>
            <Button type="submit" variant="default" disabled={busy || !changed}>
              Save changes
            </Button>
            {changed && (
              <Button
                onClick={() => {
                  setDraft({})
                  setError(null)
                }}
              >
                Discard
              </Button>
            )}
          </footer>
        )}
      </form>
      <dl className="facts">
        <div>
          <dt>User ID</dt>
          <dd>
            <Copy text={String(user.id)} label="user ID" />
          </dd>
        </div>
        {fixed.map((f) => (
          <div key={f.name}>
            <dt>{f.label}</dt>
            <dd>
              {f.type === 'date' ? (
                fullDate(user[f.name])
              ) : (
                <Value value={user[f.name]} type={f.type} />
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function Sessions({ session, user, sessions, act, ask }) {
  if (sessions === null) return <Empty title="Not shown">Your account may not see sessions.</Empty>
  if (sessions.length === 0)
    return (
      <Empty title="Not signed in anywhere">Sessions appear here when this person signs in.</Empty>
    )
  return (
    <>
      {session.can.revoke && sessions.length > 1 && (
        <header className="panel-bar">
          <p className="muted">Where this person is signed in now.</p>
          <Button onClick={() => ask('sign-out')}>Sign out everywhere</Button>
        </header>
      )}
      <ul className="rows">
        {sessions.map((s) => {
          const d = device(s.userAgent)
          const own = s.id === session.sessionId
          return (
            <li key={s.id}>
              <span className="glyph">
                <Icon name={d.mobile ? 'phone' : 'laptop'} />
              </span>
              <div>
                <b title={s.userAgent}>{d.name}</b>
                {own && <Badge variant="ok">This is you</Badge>}
                {s.impersonatedBy && <Badge variant="warn">Opened by an administrator</Badge>}
                <small>
                  {s.ipAddress ? `${s.ipAddress}, ` : ''}active <When value={s.updatedAt} />, signed
                  in {shortDate(s.createdAt)}, ends <When value={s.expiresAt} />
                </small>
              </div>
              {session.can.revoke && !own && (
                <Button
                  onClick={() =>
                    act(
                      () => api(at('users', user.id, 'sessions', s.id), { method: 'DELETE' }),
                      'Session ended',
                    )
                  }
                >
                  End session
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

function SignIn({ session, user, accounts, ask }) {
  const name = (id) =>
    id === 'credential' ? 'Password' : (session.signIn.social.find((p) => p.id === id)?.name ?? id)
  const nothing = accounts.length === 0
  return (
    <>
      {(session.has.twoFactor || !nothing) && (
        <ul className="rows">
          {session.has.twoFactor && (
            <li>
              <span className="glyph">
                <Icon name="shield" />
              </span>
              <div>
                <b>Two-factor sign-in</b>
                <small>
                  {user.twoFactorEnabled ? 'On: a code is asked for after the password' : 'Off'}
                </small>
              </div>
              {user.twoFactorEnabled && session.can.update && (
                <Button onClick={() => ask('two-factor')}>Turn off</Button>
              )}
            </li>
          )}
          {accounts.map((a) => (
            <li key={a.id}>
              <span className="glyph">
                <MethodMark id={a.providerId} name={name(a.providerId)} />
              </span>
              <div>
                <b>{name(a.providerId)}</b>
                <small>
                  {a.providerId === 'credential' ? '' : `Account ${a.accountId}, `}added{' '}
                  {shortDate(a.createdAt)}
                </small>
              </div>
              <span className="with">
                {a.providerId === 'credential' && session.can.password && (
                  <Button onClick={() => ask('password')}>Set a new password</Button>
                )}
                {session.can.update && (
                  <Button
                    onClick={() =>
                      ask({ unlink: a, last: accounts.length === 1, name: name(a.providerId) })
                    }
                  >
                    Remove
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {nothing && (
        <Empty title="No password or linked account">
          This person signs in another way, such as a link by mail or a passkey.
        </Empty>
      )}
    </>
  )
}

function SectionTab({ user, section, session, act }) {
  const { data, error, reload } = useApi(at('users', user.id, 'data', section.key))
  if (error) return <Failed error={error} retry={reload} />
  if (!data) return <Skeleton rows={3} />
  if (data.rows.length === 0)
    return <Empty title="Nothing here">{`This user has no ${section.label.toLowerCase()}.`}</Empty>
  const remove = (r) => (
    <Button
      onClick={() =>
        act(async () => {
          await api(at('users', user.id, section.key, r.id), { method: 'DELETE' })
          reload()
        }, 'Removed')
      }
    >
      Remove
    </Button>
  )
  return (
    <>
      <Rows
        columns={section.fields}
        rows={data.rows}
        names={data.names}
        action={section.removable && session.can.update ? remove : null}
      />
      {section.count > data.rows.length && (
        <p className="muted note">
          The first {count(data.rows.length)} of {count(section.count)}.
        </p>
      )}
    </>
  )
}

const titleOf = (name) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d/

function AppTab({ user, label }) {
  const { data, error, reload } = useApi(at('users', user.id, 'app', label))
  if (error) return <Failed error={error} retry={reload} />
  if (!data) return <Skeleton rows={3} />
  if (data.rows.length === 0)
    return <Empty title="Nothing here">{`This user has no ${label.toLowerCase()}.`}</Empty>
  const names = [...new Set(data.rows.flatMap((r) => Object.keys(r)))]
  const columns = names.map((name) => ({
    name,
    label: titleOf(name),
    type: data.rows.some((r) => typeof r[name] === 'string' && ISO.test(r[name]))
      ? 'date'
      : 'string',
  }))
  return <Rows columns={columns} rows={data.rows} />
}

const BAN_TIMES = [
  ['', 'Until I lift it'],
  ['86400', '1 day'],
  ['604800', '1 week'],
  ['2592000', '30 days'],
]

export function UserPage({ session, id, tab }) {
  const { data, error, reload } = useApi(at('users', id))
  const [asking, setAsking] = useState(null)
  if (error)
    return (
      <>
        <Bar
          trail={[
            ['User management', null, '/users'],
            ['Not shown', 'person'],
          ]}
        />
        {error.status === 404 ? (
          <Empty title="This user does not exist">They may have been deleted.</Empty>
        ) : (
          <Failed error={error} retry={reload} />
        )}
      </>
    )
  if (!data || String(data.user.id) !== id) return <Skeleton rows={8} />
  const { user } = data
  const { can, has } = session
  // from the sessions that are open; without one nobody knows
  const seen = data.sessions
    ?.map((s) => s.updatedAt)
    .sort()
    .at(-1)
  const self = String(user.id) === session.me.id
  const act = async (work, done) => {
    try {
      await work()
      toast(done)
      reload()
    } catch (e) {
      toast(e.message, true)
    }
  }
  const action = actionOn(id)
  const download = async () => {
    try {
      const record = await api(at('users', id, 'export'))
      save(
        new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }),
        `user-${id}.json`,
      )
    } catch (e) {
      toast(e.message, true)
    }
  }
  const impersonate = async () => {
    try {
      await call(`${session.authPrefix}/admin/impersonate-user`, {
        method: 'POST',
        body: { userId: id },
      })
      session.refresh()
    } catch (e) {
      toast(e.message, true)
    }
  }
  const tabs = [
    ['profile', 'Profile'],
    ['sessions', 'Sessions', data.sessions?.length],
    ['sign-in', 'Sign-in', data.accounts.length],
    ...data.sections.map((s) => [`data-${s.key}`, s.label, s.count]),
    ...session.userData.map((label) => [`app-${label}`, label]),
  ]
  const open = tabs.some(([key]) => key === tab) ? tab : 'profile'
  const section = data.sections.find((s) => `data-${s.key}` === open)
  return (
    <>
      <Bar
        trail={[
          ['User management', null, '/users'],
          [user.name || user.email, 'person'],
        ]}
      />
      <header className="who">
        <Avatar user={user} size="large" />
        <div>
          <h1>{user.name || user.email}</h1>
          <p>
            {user.email}
            {seen && (
              <>
                , last seen <When value={seen} />
              </>
            )}
          </p>
          <p className="tags">
            <Status user={user} />
            {rolesOf(user).map((r) => (
              <Badge key={r}>{r}</Badge>
            ))}
            {self && <Badge variant="you">You</Badge>}
          </p>
        </div>
        <div className="actions">
          {can.impersonate && !self && !user.banned && (
            <Button onClick={impersonate}>
              <Icon name="external" />
              Sign in as this user
            </Button>
          )}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button>
                Actions
                <Icon name="down" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {can.role && (
                <DropdownMenuItem onSelect={() => setAsking('role')}>Change role</DropdownMenuItem>
              )}
              {can.password && (
                <DropdownMenuItem onSelect={() => setAsking('password')}>
                  Set a new password
                </DropdownMenuItem>
              )}
              {can.update && has.resetMail && (
                <DropdownMenuItem
                  onSelect={() => act(() => action('reset-mail'), 'Password reset mail sent')}
                >
                  Send password reset mail
                </DropdownMenuItem>
              )}
              {can.update && has.verificationMail && user.emailVerified === false && (
                <DropdownMenuItem
                  onSelect={() => act(() => action('verification-mail'), 'Verification mail sent')}
                >
                  Send verification mail
                </DropdownMenuItem>
              )}
              {can.revoke && data.sessions?.length > 0 && (
                <DropdownMenuItem onSelect={() => setAsking('sign-out')}>
                  Sign out everywhere
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={download}>Download their data</DropdownMenuItem>
              {can.ban &&
                !self &&
                (user.banned ? (
                  <DropdownMenuItem onSelect={() => act(() => action('unban'), 'Ban lifted')}>
                    Lift the ban
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem variant="destructive" onSelect={() => setAsking('ban')}>
                    Ban user
                  </DropdownMenuItem>
                ))}
              {can.delete && !self && (
                <DropdownMenuItem variant="destructive" onSelect={() => setAsking('delete')}>
                  Delete user
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {user.banned && (
        <p className="notice bad">
          <b>Banned{user.banExpires ? ` until ${fullDate(user.banExpires)}` : ''}.</b>{' '}
          {user.banReason || ''}
        </p>
      )}
      <nav className="tabs" aria-label="About this user">
        {tabs.map(([key, label, n]) => (
          <a
            key={key}
            href={`#${at('users', id, key)}`}
            aria-current={key === open ? 'page' : null}
          >
            {label}
            {n !== undefined && <span>{count(n)}</span>}
          </a>
        ))}
      </nav>
      <div className="panel">
        {open === 'profile' && <Profile session={session} user={user} reload={reload} />}
        {open === 'sessions' && (
          <Sessions
            session={session}
            user={user}
            sessions={data.sessions}
            act={act}
            ask={setAsking}
          />
        )}
        {open === 'sign-in' && (
          <SignIn session={session} user={user} accounts={data.accounts} ask={setAsking} />
        )}
        {section && (
          <SectionTab key={section.key} session={session} user={user} section={section} act={act} />
        )}
        {open.startsWith('app-') && <AppTab key={open} user={user} label={open.slice(4)} />}
      </div>
      {asking && (
        <Ask
          what={asking}
          session={session}
          user={user}
          action={action}
          reload={reload}
          onClose={() => setAsking(null)}
          onDeleted={() => go('/users')}
        />
      )}
    </>
  )
}

export function Ask({ what, session, user, action, reload, onClose, onDeleted }) {
  const name = user.name || user.email
  const [roles, setRoles] = useState(rolesOf(user))
  const [reason, setReason] = useState('')
  const [seconds, setSeconds] = useState('')
  const [password, setPassword] = useState('')
  const [typed, setTyped] = useState('')
  const done = (work, text) => async () => {
    await work()
    toast(text)
    reload()
  }
  if (what === 'role') {
    const known = [...new Set([...session.roles.suggested, ...rolesOf(user)])]
    return (
      <FormDialog
        title={`Change the role of ${name}`}
        submit="Change role"
        onClose={onClose}
        ready={roles.length > 0}
        onSubmit={done(() => action('role', { roles }), 'Role changed')}
      >
        {session.roles.known.length === 0 ? (
          <label>
            Role
            <Input
              id="role"
              required
              list="roles"
              value={roles[0] ?? ''}
              onChange={(e) => setRoles(e.target.value.trim() ? [e.target.value.trim()] : [])}
            />
            <datalist id="roles">
              {known.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            <small>Your configuration does not list the roles, so check the spelling.</small>
          </label>
        ) : session.roles.several ? (
          known.map((r) => (
            <label key={r} className="tick" htmlFor={`role-${r}`}>
              <Checkbox
                id={`role-${r}`}
                checked={roles.includes(r)}
                onCheckedChange={(on) =>
                  setRoles(on ? [...roles, r] : roles.filter((x) => x !== r))
                }
              />
              {r}
            </label>
          ))
        ) : (
          <RadioGroup aria-label="Role" value={roles[0] ?? ''} onValueChange={(r) => setRoles([r])}>
            {known.map((r) => (
              <label key={r} className="tick" htmlFor={`role-${r}`}>
                <RadioGroupItem id={`role-${r}`} value={r} />
                {r}
              </label>
            ))}
          </RadioGroup>
        )}
      </FormDialog>
    )
  }
  if (what === 'password')
    return (
      <FormDialog
        title={`Set a new password for ${name}`}
        submit="Set password"
        onClose={onClose}
        onSubmit={done(() => action('password', { password }), 'Password set')}
      >
        <PasswordField
          value={password}
          min={session.minPasswordLength}
          onChange={setPassword}
          required
          help="They are signed out everywhere and sign in with this one."
        />
      </FormDialog>
    )
  if (what === 'ban')
    return (
      <FormDialog
        title={`Ban ${name}?`}
        submit="Ban user"
        danger
        onClose={onClose}
        onSubmit={done(
          () =>
            action('ban', {
              ...(reason && { reason }),
              ...(seconds && { seconds: Number(seconds) }),
            }),
          'User banned',
        )}
      >
        <p>They are signed out everywhere and cannot sign in.</p>
        <label>
          Reason
          <Input
            id="reason"
            value={reason}
            maxLength="500"
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <label>
          How long
          <Choice id="ban-time" value={seconds} onChange={setSeconds} options={BAN_TIMES} />
        </label>
      </FormDialog>
    )
  if (what === 'sign-out')
    return (
      <FormDialog
        title={`Sign ${name} out everywhere?`}
        submit="Sign out everywhere"
        onClose={onClose}
        onSubmit={done(() => action('sign-out'), 'Signed out everywhere')}
      >
        <p>Every session ends. They can sign in again.</p>
      </FormDialog>
    )
  if (what === 'two-factor')
    return (
      <FormDialog
        title={`Turn off two-factor for ${name}?`}
        submit="Turn off"
        danger
        onClose={onClose}
        onSubmit={done(() => action('reset-two-factor'), 'Two-factor turned off')}
      >
        <p>
          For someone who lost their device. Their password alone is then enough to sign in, until
          they set it up again.
        </p>
      </FormDialog>
    )
  if (what === 'delete')
    return (
      <FormDialog
        title={`Delete ${name}?`}
        submit="Delete user"
        danger
        onClose={onClose}
        ready={typed.trim().toLowerCase() === user.email}
        onSubmit={async () => {
          await api(at('users', user.id), { method: 'DELETE' })
          toast({ title: `“${name}” deleted`, detail: 'Their account and sessions are gone.' })
          onDeleted()
        }}
      >
        <p>Their account, sessions and sign-in methods are removed. This cannot be undone.</p>
        <label>
          Type {user.email} to confirm
          <Input
            id="confirm"
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
      </FormDialog>
    )
  return (
    <FormDialog
      title={`Remove ${what.name} from ${name}?`}
      submit="Remove"
      danger
      onClose={onClose}
      onSubmit={done(
        () => api(at('users', user.id, 'accounts', what.unlink.id), { method: 'DELETE' }),
        'Sign-in method removed',
      )}
    >
      <p>
        {what.last
          ? 'This is their only password or linked account. Without it they may not be able to sign in.'
          : 'They can still sign in with their other methods.'}
      </p>
    </FormDialog>
  )
}
