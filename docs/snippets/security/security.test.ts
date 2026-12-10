import { expect, it } from 'bun:test'
import { app } from './security'

it('the security guide behaves as written', async () => {
  const get = await app.handle(
    new Request('http://localhost/loans/', { headers: { origin: 'https://app.example.com' } }),
  )
  // not logged in, but the browser can still read the answer, and the defaults are there
  expect(get.status).toBe(401)
  expect(get.headers.get('access-control-allow-origin')).toBe('https://app.example.com')
  expect(get.headers.get('x-content-type-options')).toBe('nosniff')
  // overridden
  expect(get.headers.get('x-frame-options')).toBe('SAMEORIGIN')
})
