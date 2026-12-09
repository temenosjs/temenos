import { expect, it } from 'bun:test'
import { app } from './app'

it('POST answers 201 with only the schema fields and an ISO date', async () => {
  const response = await app.handle(new Request('http://localhost/loans', { method: 'POST' }))
  expect(response.status).toBe(201)
  expect(await response.json()).toEqual({ id: 1, bookId: 'b1', dueAt: '2026-01-02T03:04:05.000Z' })
})

it('DELETE with nothing to return answers 204', async () => {
  const response = await app.handle(new Request('http://localhost/loans/1', { method: 'DELETE' }))
  expect(response.status).toBe(204)
  expect(await response.text()).toBe('')
})
