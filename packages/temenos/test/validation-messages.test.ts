import { describe, expect, it } from 'bun:test'
import { friendlyMessage } from '../src/validation/messages'

type E = { message: string; schema?: Record<string, unknown> }
const msg = (message: string, schema?: Record<string, unknown>) =>
  friendlyMessage({ message, schema } as E as never)

describe('friendlyMessage', () => {
  it.each([
    ['Expected required property', 'Required'],
    ['Expected string', 'Must be text'],
    ['Expected number', 'Must be a number'],
    ['Expected integer', 'Must be a whole number'],
    ['Expected boolean', 'Must be true or false'],
    ['Expected array', 'Must be a list'],
    ['Expected object', 'Must be an object'],
    ['Expected string length greater or equal to 3', 'Must be at least 3 characters'],
    ['Expected string length less or equal to 40', 'Must be at most 40 characters'],
    ['Expected number to be greater or equal to 1', 'Must be at least 1'],
    ['Expected number to be less or equal to 100', 'Must be at most 100'],
    ['Expected number to be a multiple of 1', 'Must be a whole number'],
    ['Expected array length greater or equal to 2', 'Must have at least 2 items'],
    ['Expected array length less or equal to 5', 'Must have at most 5 items'],
    ["Expected string to match 'temenos-email' format", 'Must be a valid email address'],
    ["Expected string to match 'email' format", 'Must be a valid email address'],
    ["Expected string to match 'temenos-url' format", 'Must be an http or https URL'],
    ["Expected string to match 'temenos-phone-IN' format", 'Must be a valid phone number'],
    ["Expected string to match 'temenos-phone-intl' format", 'Must be a valid phone number'],
    ["Expected string to match 'uuid' format", 'Must be a valid UUID'],
    ["Expected string to match 'date-time' format", 'Must be a valid date and time'],
    ["Expected string to match 'weird' format", "Must match the 'weird' format"],
    ['Something unexpected', 'Something unexpected'],
  ])('%s -> %s', (raw, expected) => {
    expect(msg(raw)).toBe(expected)
  })

  it('lists the allowed values of a union of literals', () => {
    expect(
      msg('Expected union value', { anyOf: [{ const: 'a' }, { const: 'b' }, { const: 3 }] }),
    ).toBe('Must be one of: a, b, 3')
  })

  it('calls a numeric union (t.Numeric) a number', () => {
    expect(
      msg('Expected union value', {
        anyOf: [{ type: 'string', format: 'numeric' }, { type: 'number' }],
      }),
    ).toBe('Must be a number')
  })

  it('falls back to a plain message for other unions', () => {
    expect(msg('Expected union value', { anyOf: [{ type: 'string' }, { type: 'boolean' }] })).toBe(
      'Invalid value',
    )
  })
})
