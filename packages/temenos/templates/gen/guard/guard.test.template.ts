import { expect, it } from 'bun:test'
import { ForbiddenException } from 'temenos'
import { {{camel}} } from './{{name}}'

it('stops a request when the rule is not met', () => {
  expect({{camel}}).toThrow(ForbiddenException)
})
