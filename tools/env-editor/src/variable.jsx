import { EyeIcon, EyeOffIcon } from 'lucide-react'
import { useState } from 'react'
import { Choice, Dot, ICONS, Icon } from '../../user-dashboard/src/components/pieces'
import { Badge } from '../../user-dashboard/src/components/ui/badge'
import { Button } from '../../user-dashboard/src/components/ui/button'
import { Input } from '../../user-dashboard/src/components/ui/input'
import { count } from '../../user-dashboard/src/lib/words'

Object.assign(ICONS, { show: EyeIcon, hide: EyeOffIcon })

export const LOCAL = '.env.local'

const TYPES = {
  string: 'Text',
  number: 'Number',
  integer: 'Whole number',
  boolean: 'True or false',
  list: 'List',
  enum: 'Choice',
  object: 'Object',
  unknown: 'Mixed',
}

const SOURCES = { environment: 'Shell', default: 'Default', unset: 'Not set' }

/** What the schema asks for, in words. */
function rules(v) {
  const parts = [v.schema, ...(v.schema?.anyOf ?? [])].filter(Boolean)
  const rule = (name) => parts.find((p) => p[name] !== undefined)?.[name]
  const [min, max, short, long] = ['minimum', 'maximum', 'minLength', 'maxLength'].map(rule)
  const said = rule('description')
  const words = []
  if (said) words.push(/[.!?]$/.test(said) ? said : `${said}.`)
  if (min !== undefined && max !== undefined) words.push(`From ${count(min)} to ${count(max)}.`)
  else if (min !== undefined) words.push(`${count(min)} or more.`)
  else if (max !== undefined) words.push(`${count(max)} or less.`)
  if (short > 1) words.push(`At least ${count(short)} characters.`)
  if (long !== undefined) words.push(`At most ${count(long)} characters.`)
  if (v.type === 'list') words.push('Separate the items with commas.')
  if (v.default !== undefined && v.source !== 'default')
    words.push(`Default: ${asText(v.default) || 'empty'}.`)
  return words.join(' ')
}

const asText = (value) =>
  Array.isArray(value)
    ? value.join(',')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)

function Field({ v, id, value, onChange, onEnter, ...props }) {
  const [shown, setShown] = useState(false)
  if (v.type === 'boolean' || v.type === 'enum') {
    const values = v.type === 'boolean' ? ['true', 'false'] : (v.values ?? [])
    // the shell or a file may hold something the schema refuses: show it, it is what needs fixing
    const all = value && !values.includes(value) ? [value, ...values] : values
    return (
      <Choice
        id={id}
        className="max-md:text-[13px]"
        value={value || undefined}
        onChange={onChange}
        placeholder={v.default === undefined ? 'Choose' : `${asText(v.default)} (default)`}
        options={all.filter(Boolean).map((o) => [o, o])}
      />
    )
  }
  const numeric = v.type === 'number' || v.type === 'integer'
  const input = (
    <Input
      id={id}
      // the shared input is 16px on a phone; this page is only ever opened on a computer
      className="mono text-[12px] max-md:text-[12px]"
      type={v.secret && !shown ? 'password' : 'text'}
      inputMode={numeric ? 'decimal' : undefined}
      // or the browser fills in a password it knows
      autoComplete={v.secret ? 'new-password' : 'off'}
      spellCheck={false}
      placeholder={
        v.secret
          ? v.set
            ? '•••••••• Type to replace'
            : 'Type a value'
          : v.default === undefined
            ? 'Type a value'
            : asText(v.default) || 'Empty'
      }
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) onEnter()
      }}
      {...props}
    />
  )
  if (!v.secret) return input
  const label = shown ? 'Hide what you type' : 'Show what you type'
  return (
    <span className="covered">
      {input}
      {value && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          onClick={() => setShown(!shown)}
        >
          <Icon name={shown ? 'hide' : 'show'} />
        </Button>
      )}
    </span>
  )
}

export function Variable({ v, draft, error, busy, onChange, onSave, onDrop, onRemove }) {
  const id = `value-${v.name}`
  const changed = draft !== undefined
  const problem = error ?? (changed || v.valid ? undefined : (v.problem ?? 'This value is invalid'))
  const help = rules(v)
  const removal = `Remove ${v.name} from ${LOCAL}`
  return (
    <li className={problem ? 'variable wrong' : 'variable'}>
      <div className="what">
        <label htmlFor={id}>
          <code>{v.name}</code>
        </label>
        <small>
          {TYPES[v.type]}
          {v.required && ', required'}
          {v.secret && (
            <Badge>
              <Icon name="lock" />
              Secret
            </Badge>
          )}
        </small>
      </div>
      <div className="value">
        <Field
          v={v}
          id={id}
          value={draft ?? v.value ?? ''}
          onChange={onChange}
          onEnter={() => changed && !busy && onSave()}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${id}-help`}
        />
        <div id={`${id}-help`}>
          {problem && (
            <p className="bad" role={error ? 'alert' : undefined}>
              {problem}
            </p>
          )}
          {v.source === 'environment' && (
            <p>Your shell sets this, and the shell wins over every file. Unset it there first.</p>
          )}
          {help && <p>{help}</p>}
        </div>
      </div>
      <div className="origin">
        {changed ? (
          <>
            <Button variant="default" disabled={busy} onClick={onSave}>
              Save
            </Button>
            <Button variant="ghost" disabled={busy} onClick={onDrop}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Dot tone={v.valid ? (v.source === LOCAL ? 'local' : '') : 'bad'}>
              {SOURCES[v.source] ?? v.source}
            </Dot>
            {v.source === LOCAL && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={removal}
                title={removal}
                disabled={busy}
                onClick={onRemove}
              >
                <Icon name="trash" />
              </Button>
            )}
          </>
        )}
      </div>
    </li>
  )
}
