import { expect, it } from 'bun:test'
import { app } from './rate-limit'

const call = (path: string, method = 'GET') =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { 'x-forwarded-for': '203.0.113.7' },
    }),
  )

it('the rate limit guide behaves as written', async () => {
  const first = await call('/members/')
  expect(first.headers.get('ratelimit-limit')).toBe('100')

  for (let i = 0; i < 5; i++) expect((await call('/members/login', 'POST')).status).toBe(201)
  const blocked = await call('/members/login', 'POST')
  expect(blocked.status).toBe(429)
  expect(((await blocked.json()) as { code: string }).code).toBe('RATE_LIMITED')
  expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)

  for (let i = 0; i < 150; i++) expect((await call('/members/ping')).status).toBe(200)
})
