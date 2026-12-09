import { expect, it } from 'bun:test'
import { app } from './loans'

const call = (path: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost${path}`, init))

it('requires a login by default', async () => {
  const response = await call('/loans')
  expect(response.status).toBe(401)
  expect(await response.json()).toMatchObject({ code: 'UNAUTHORIZED' })
})

it('public routes answer without a login and can be cached', async () => {
  const response = await call('/loans/catalog')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  const again = await call('/loans/catalog', {
    headers: { 'if-none-match': response.headers.get('etag') as string },
  })
  expect(again.status).toBe(304)
})
