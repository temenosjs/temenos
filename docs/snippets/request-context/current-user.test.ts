import { expect, it } from 'bun:test'
import { greeting } from './current-user'

it('greets a guest when nobody is logged in', () => {
  expect(greeting()).toBe('Hello guest')
})
