import { expect, it } from 'bun:test'
import { auditEntry, closeOverdue } from './request-info'

it('runs script code as work of the app, with a request id and no client address', async () => {
  const entry = await closeOverdue()
  expect(entry).toMatchObject({ action: 'loans.close-overdue', userId: null, ip: null })
  expect(entry.requestId).toEqual(expect.any(String))
})

it('has no request outside one', () => {
  expect(auditEntry('x')).toEqual({ action: 'x', userId: null, requestId: null, ip: null })
})
