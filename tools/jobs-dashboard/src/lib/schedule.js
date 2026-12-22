const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const NICKNAMES = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
}
const number = (text) => (/^\d+$/.test(text) ? Number(text) : null)
const clock = (hour, minute) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
const every = (text, unit) => {
  if (text === '*') return `Every ${unit}`
  const step = number(/^\*\/(\d+)$/.exec(text)?.[1] ?? '')
  return step === null ? null : step === 1 ? `Every ${unit}` : `Every ${step} ${unit}s`
}
const day = (text) => {
  const at = number(text)
  return at === null
    ? (DAYS.find((d) => d.slice(0, 3).toLowerCase() === text.toLowerCase()) ?? null)
    : (DAYS[at % 7] ?? null)
}

/** The usual schedules in words, or null: a wrong reading would be worse than the expression alone. */
export function inWords(expression) {
  const parts = (NICKNAMES[expression.trim()] ?? expression).trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [minute, hour, date, month, weekday] = parts
  if (month !== '*') return null
  const m = number(minute)
  const h = number(hour)
  const anyDay = date === '*' && weekday === '*'
  if (anyDay && hour === '*') {
    if (m === null) return every(minute, 'minute')
    return m === 0 ? 'Every hour' : `Every hour at ${m} past`
  }
  if (m === null) return null
  if (h === null) {
    const hours = anyDay && every(hour, 'hour')
    return hours ? (m === 0 ? hours : `${hours} at ${m} past`) : null
  }
  const time = clock(h, m)
  if (anyDay) return `Every day at ${time}`
  if (date === '*') {
    if (/^(1-5|mon-fri)$/i.test(weekday)) return `Monday to Friday at ${time}`
    const names = weekday.split(',').map(day)
    if (names.includes(null)) return null
    const last = names.pop()
    return `Every ${names.length > 0 ? `${names.join(', ')} and ${last}` : last} at ${time}`
  }
  const on = number(date)
  return weekday === '*' && on !== null ? `Day ${on} of every month at ${time}` : null
}
