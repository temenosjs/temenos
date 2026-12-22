export const count = (n) => new Intl.NumberFormat().format(n)
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`
export const fullDate = (value) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const joined = (value) =>
  new Date(value).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
export const shortDate = (value) =>
  new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' })
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
const UNITS = [
  ['year', 31536e3],
  ['month', 2592e3],
  ['week', 604800],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
]
export function ago(value) {
  const seconds = (new Date(value).getTime() - Date.now()) / 1000
  for (const [unit, size] of UNITS)
    if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit)
  return 'just now'
}
export const When = ({ value }) =>
  value ? (
    <time dateTime={String(value)} title={fullDate(value)}>
      {ago(value)}
    </time>
  ) : (
    <span className="muted">Never</span>
  )

export function device(agent) {
  if (!agent) return { name: 'Unknown device', mobile: false }
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /OPR\//.test(agent)
      ? 'Opera'
      : /Firefox\/|FxiOS/.test(agent)
        ? 'Firefox'
        : /Chrome\/|CriOS/.test(agent)
          ? 'Chrome'
          : /Safari\//.test(agent)
            ? 'Safari'
            : null
  const system = /iPhone/.test(agent)
    ? 'iPhone'
    : /iPad/.test(agent)
      ? 'iPad'
      : /Android/.test(agent)
        ? 'Android'
        : /Mac OS X/.test(agent)
          ? 'macOS'
          : /Windows/.test(agent)
            ? 'Windows'
            : /CrOS/.test(agent)
              ? 'ChromeOS'
              : /Linux/.test(agent)
                ? 'Linux'
                : null
  const mobile = /iPhone|iPad|Android/.test(agent)
  if (browser && system) return { name: `${browser} on ${system}`, mobile }
  return { name: browser || system || agent.slice(0, 40), mobile }
}

export const rolesOf = (user) =>
  user.role
    ? String(user.role)
        .split(',')
        .map((r) => r.trim())
    : []

const NAMES = { createdAt: 'Joined date', twoFactorEnabled: 'Two-factor', updatedAt: 'Last change' }
export const nameOf = (f) => NAMES[f.name] ?? f.label
const TYPE_ICONS = {
  role: 'role',
  twoFactorEnabled: 'shield',
  date: 'calendar',
  number: 'number',
  boolean: 'toggle',
  choice: 'list',
  list: 'list',
}
export const iconOf = (f) => TYPE_ICONS[f.name] ?? TYPE_ICONS[f.type] ?? 'text'

/** Any value of any field, as something a person reads. */
export function Value({ value, type }) {
  if (value === null || value === undefined || value === '')
    return <span className="muted">Not set</span>
  if (type === 'boolean' || typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (type === 'date') return <time title={fullDate(value)}>{shortDate(value)}</time>
  if (Array.isArray(value) && value.every((v) => typeof v !== 'object'))
    return value.join(', ') || <span className="muted">None</span>
  if (typeof value === 'object') return <code>{JSON.stringify(value)}</code>
  return String(value)
}
