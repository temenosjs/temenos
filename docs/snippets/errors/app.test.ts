import { expect, it } from 'bun:test'
import { app } from './app'

it('a built-in exception becomes a 404 body', async () => {
  const response = await app.handle(new Request('http://localhost/members/7'))
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({
    statusCode: 404,
    error: 'Not Found',
    message: 'Member 7 not found',
    code: 'NOT_FOUND',
  })
})

it('a module error carries its code and details', async () => {
  const response = await app.handle(new Request('http://localhost/loans', { method: 'POST' }))
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({
    code: 'LIMIT_REACHED',
    message: 'Too many books',
    details: { max: 3 },
  })
})
