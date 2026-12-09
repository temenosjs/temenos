import { expect, it } from 'bun:test'
import { app } from './app'

it('serves a request and returns the request id header', async () => {
  const response = await app.handle(new Request('http://localhost/ping'))
  expect(response.status).toBe(200)
  expect(await response.text()).toBe('pong')
  expect(response.headers.get('x-request-id')).toMatch(/^[a-z0-9]+$/)
})
