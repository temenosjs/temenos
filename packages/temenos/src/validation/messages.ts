/** The part of a TypeBox/Elysia validation error that message mapping needs. */
export interface RawIssue {
  readonly message: string
  readonly schema?: unknown
}

const FORMAT_MESSAGES: Record<string, string> = {
  email: 'Must be a valid email address',
  url: 'Must be an http or https URL',
  uuid: 'Must be a valid UUID',
  'date-time': 'Must be a valid date and time',
  date: 'Must be a valid date',
  time: 'Must be a valid time',
}

const FIXED: Record<string, string> = {
  'Expected required property': 'Required',
  'Expected string': 'Must be text',
  'Expected number': 'Must be a number',
  'Expected integer': 'Must be a whole number',
  'Expected boolean': 'Must be true or false',
  'Expected array': 'Must be a list',
  'Expected object': 'Must be an object',
}

function formatMessage(name: string): string {
  const base = name.replace(/^temenos-/, '')
  if (base === 'email' || base === 'url') return FORMAT_MESSAGES[base] as string
  if (base.startsWith('phone-')) return 'Must be a valid phone number'
  return FORMAT_MESSAGES[name] ?? `Must match the '${name}' format`
}

function unionMessage(schema: unknown): string {
  const members = (schema as { anyOf?: Record<string, unknown>[] } | undefined)?.anyOf
  if (!members) return 'Invalid value'
  if (members.every((m) => 'const' in m)) {
    return `Must be one of: ${members.map((m) => String(m.const)).join(', ')}`
  }
  if (members.some((m) => m.type === 'number') && members.some((m) => m.format === 'numeric')) {
    return 'Must be a number'
  }
  return 'Invalid value'
}

/** Turns an Elysia/TypeBox message into one a client can show next to a field. Unknown messages pass through. */
export function friendlyMessage(issue: RawIssue): string {
  const { message } = issue
  const fixed = FIXED[message]
  if (fixed) return fixed
  if (message === 'Expected union value') return unionMessage(issue.schema)

  let match = /^Expected string length greater or equal to (\d+)$/.exec(message)
  if (match) return `Must be at least ${match[1]} characters`
  match = /^Expected string length less or equal to (\d+)$/.exec(message)
  if (match) return `Must be at most ${match[1]} characters`
  match = /^Expected number to be greater or equal to (-?[\d.]+)$/.exec(message)
  if (match) return `Must be at least ${match[1]}`
  match = /^Expected number to be less or equal to (-?[\d.]+)$/.exec(message)
  if (match) return `Must be at most ${match[1]}`
  match = /^Expected number to be a multiple of ([\d.]+)$/.exec(message)
  if (match)
    return match[1] === '1' ? 'Must be a whole number' : `Must be a multiple of ${match[1]}`
  match = /^Expected array length greater or equal to (\d+)$/.exec(message)
  if (match) return `Must have at least ${match[1]} items`
  match = /^Expected array length less or equal to (\d+)$/.exec(message)
  if (match) return `Must have at most ${match[1]} items`
  match = /^Expected string to match '(.+)' format$/.exec(message)
  if (match) return formatMessage(match[1] as string)
  return message
}
