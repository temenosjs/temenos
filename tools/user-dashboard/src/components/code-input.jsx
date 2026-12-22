import { useEffect, useRef, useState } from 'react'

/**
 * A code of `digits` digits: one real field, so pasting and the phone's own suggestion work, drawn as boxes.
 * `onDone` runs once all digits are there.
 */
export function CodeInput({ digits, value, onChange, onDone, disabled, invalid }) {
  const field = useRef(null)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!disabled) field.current?.focus()
  }, [disabled])
  return (
    <div className="code-boxes" data-invalid={invalid || undefined}>
      <input
        ref={field}
        id="code"
        aria-label={`Code, ${digits} digits`}
        aria-invalid={invalid || undefined}
        required
        disabled={disabled}
        autoComplete="one-time-code"
        inputMode="numeric"
        pattern={`[0-9]{${digits}}`}
        title={`${digits} digits`}
        maxLength={digits}
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        // `maxLength` would cut a pasted "123 456" before the space is taken out
        onPaste={(e) => {
          e.preventDefault()
          enter(e.clipboardData.getData('text'))
        }}
        onChange={(e) => enter(e.target.value)}
        // typing always goes on at the end, where the marked box is
        onSelect={(e) => {
          const end = e.target.value.length
          if (e.target.selectionStart !== end && e.target.selectionEnd !== end)
            e.target.setSelectionRange(end, end)
        }}
      />
      <span aria-hidden="true">
        {Array.from({ length: digits }, (_, i) => i).map((i) => (
          <i
            key={i}
            className={focused && i === Math.min(value.length, digits - 1) ? 'next' : undefined}
          >
            {value[i]}
          </i>
        ))}
      </span>
    </div>
  )
  function enter(text) {
    const next = text.replace(/\D/g, '').slice(0, digits)
    if (next === value) return
    onChange(next)
    if (next.length === digits) onDone(next)
  }
}
