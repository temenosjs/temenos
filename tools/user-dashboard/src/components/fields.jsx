import { useState } from 'react'
import { Choice } from './pieces'
import { Button } from './ui/button'
import { Input, Textarea } from './ui/input'
import { Switch } from './ui/switch'

const randomPassword = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(15)))).replace(/[+/=]/g, 'x')

export const PasswordField = ({ value, min, onChange, help, required }) => (
  <label>
    Password
    <span className="with">
      <Input
        id="new-password"
        className="mono"
        autoComplete="off"
        spellCheck={false}
        minLength={min}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button onClick={() => onChange(randomPassword())}>Generate</Button>
    </span>
    <small>
      {help ? `${help} ` : ''}At least {min} characters. It is shown only now.
    </small>
  </label>
)

const toLocalInput = (value) => {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/** The right control for a field of the Better Auth configuration. */
export function FieldInput({ field, value, onChange, disabled }) {
  const id = `field-${field.name}`
  if (field.type === 'boolean')
    return (
      <label className="switch">
        <Switch id={id} checked={value === true} disabled={disabled} onCheckedChange={onChange} />
        {field.label}
      </label>
    )
  const common = { id, disabled, required: field.required && field.name !== 'image' }
  let control
  if (field.type === 'choice')
    control = (
      <Choice
        {...common}
        value={value ?? ''}
        onChange={(v) => onChange(v || null)}
        placeholder={field.required ? 'Choose' : 'Not set'}
        options={[
          ...(field.required ? [] : [['', 'Not set']]),
          ...field.choices.map((c) => [c, c]),
        ]}
      />
    )
  else if (field.type === 'date')
    control = (
      <Input
        {...common}
        type="datetime-local"
        value={toLocalInput(value)}
        onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)}
      />
    )
  else if (field.type === 'number')
    control = (
      <Input
        {...common}
        type="number"
        step="any"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      />
    )
  else if (field.type === 'list')
    control = <Lines common={common} value={value} onChange={onChange} />
  else if (field.type === 'json')
    control = <Json common={common} value={value} onChange={onChange} />
  else
    control = (
      <Input
        {...common}
        type={field.name === 'email' ? 'email' : 'text'}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      />
    )
  return (
    <label htmlFor={id}>
      {field.label}
      {control}
    </label>
  )
}

function Lines({ common, value, onChange }) {
  const [text, setText] = useState((value ?? []).join('\n'))
  return (
    <>
      <Textarea
        {...common}
        rows="3"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          onChange(
            e.target.value
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean),
          )
        }}
      />
      <small>One per line.</small>
    </>
  )
}

function Json({ common, value, onChange }) {
  const [text, setText] = useState(value == null ? '' : JSON.stringify(value, null, 2))
  return (
    <Textarea
      {...common}
      className="mono"
      rows="5"
      value={text}
      onChange={(e) => {
        const next = e.target.value
        setText(next)
        try {
          const parsed = next.trim() ? JSON.parse(next) : null
          e.target.setCustomValidity('')
          onChange(parsed)
        } catch {
          e.target.setCustomValidity('This is not valid JSON')
        }
      }}
    />
  )
}
