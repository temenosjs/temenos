import { useState } from 'react'
import { FieldInput, PasswordField } from '../components/fields'
import { Choice, FormDialog, toast } from '../components/pieces'
import { Input } from '../components/ui/input'
import { actionOn, api, at, PATCH } from '../lib/api'
import { go } from '../lib/route'
import { rolesOf } from '../lib/words'

/** Says that a user was changed, with a way back: the values from before are written again. */
export function updated(user, draft, roles, reload, view) {
  const before = Object.fromEntries(Object.keys(draft).map((k) => [k, user[k] ?? null]))
  toast({
    title: `“${user.name || user.email}” details updated`,
    detail: 'The changes are saved.',
    actions: [
      {
        label: 'Undo',
        run: async () => {
          try {
            if (Object.keys(before).length > 0) await PATCH(user.id, before)
            if (roles) await actionOn(user.id)('role', { roles: rolesOf(user) })
            toast('Changes undone')
          } catch (e) {
            toast(e.message, true)
          }
          reload()
        },
      },
      view && { label: 'View profile', run: () => go(at('users', user.id)) },
    ].filter(Boolean),
  })
}

export function EditUser({ session, user, reload, onClose }) {
  const [draft, setDraft] = useState({})
  const had = rolesOf(user)
  const [role, setRole] = useState(had[0] ?? '')
  const known = [...new Set([...session.roles.suggested, ...had])]
  // several roles, or roles nobody listed: that has its own dialog on the user's page
  const oneRole = session.can.role && had.length <= 1 && session.roles.suggested.length > 0
  const fields = session.fields
    .filter((f) => f.edit && session.can[f.edit])
    .sort((a, b) => (a.type === 'boolean') - (b.type === 'boolean'))
  const newRole = oneRole && role && role !== had[0] ? role : null
  const set = (field) => (value) => {
    const next = { ...draft, [field.name]: value }
    if (JSON.stringify(value) === JSON.stringify(user[field.name] ?? null)) delete next[field.name]
    setDraft(next)
  }
  return (
    <FormDialog
      title={`Edit ${user.name || user.email}`}
      submit="Save changes"
      wide
      onClose={onClose}
      ready={newRole !== null || Object.keys(draft).length > 0}
      onSubmit={async () => {
        if (Object.keys(draft).length > 0) await PATCH(user.id, draft)
        if (newRole) await actionOn(user.id)('role', { roles: [newRole] })
        updated(user, draft, newRole && had.length > 0, reload, true)
        reload()
      }}
    >
      <div className="fields two">
        {fields
          .filter((f) => f.type !== 'boolean')
          .map((f) => (
            <FieldInput
              key={f.name}
              field={f}
              value={f.name in draft ? draft[f.name] : user[f.name]}
              onChange={set(f)}
            />
          ))}
        {oneRole && (
          <label>
            Role
            <Choice
              id="edit-role"
              value={role}
              onChange={setRole}
              options={[...(had[0] ? [] : [['', 'None']]), ...known.map((r) => [r, r])]}
            />
          </label>
        )}
        {fields
          .filter((f) => f.type === 'boolean')
          .map((f) => (
            <FieldInput
              key={f.name}
              field={f}
              value={f.name in draft ? draft[f.name] : user[f.name]}
              onChange={set(f)}
            />
          ))}
      </div>
    </FormDialog>
  )
}

export function CreateUser({ session, onClose }) {
  const extra = session.fields.filter(
    (f) => f.edit === 'update' && f.required && !['name', 'image'].includes(f.name),
  )
  const [form, setForm] = useState({ email: '', name: '', password: '', role: '' })
  const [data, setData] = useState({})
  const set = (name) => (e) => setForm({ ...form, [name]: e.target.value })
  return (
    <FormDialog
      title="Add user"
      submit="Add user"
      onClose={onClose}
      onSubmit={async () => {
        const { id } = await api('/users', {
          method: 'POST',
          body: {
            email: form.email.trim(),
            name: form.name.trim(),
            ...(form.password && { password: form.password }),
            ...(form.role && { role: [form.role] }),
            ...(Object.keys(data).length > 0 && { data }),
          },
        })
        toast('User added')
        go(at('users', id))
      }}
    >
      <label>
        Name
        <Input id="new-name" required value={form.name} onChange={set('name')} />
      </label>
      <label>
        Email
        <Input id="new-email" type="email" required value={form.email} onChange={set('email')} />
      </label>
      {session.signIn.password && (
        <PasswordField
          value={form.password}
          min={session.minPasswordLength}
          onChange={(password) => setForm({ ...form, password })}
          help="Leave empty for someone who signs in another way."
        />
      )}
      {session.can.role && session.roles.suggested.length > 0 && (
        <label>
          Role
          <Choice
            id="new-role"
            value={form.role}
            onChange={(role) => setForm({ ...form, role })}
            options={[['', 'Default role'], ...session.roles.suggested.map((r) => [r, r])]}
          />
        </label>
      )}
      {extra.map((f) => (
        <FieldInput
          key={f.name}
          field={f}
          value={data[f.name]}
          onChange={(v) => setData({ ...data, [f.name]: v })}
        />
      ))}
    </FormDialog>
  )
}
