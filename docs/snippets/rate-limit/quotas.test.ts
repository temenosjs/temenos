import { expect, it } from 'bun:test'
import { app, loginApp } from './quotas'

const books = (tenant: string, address: string) =>
  app.handle(
    new Request('http://localhost/books/', {
      headers: { 'x-tenant': tenant, 'x-forwarded-for': address },
    }),
  )

it('a tenant gets the budget of its plan, across all its addresses', async () => {
  for (let i = 0; i < 60; i++) expect((await books('acme', `198.51.100.${i}`)).status).toBe(200)
  const refused = await books('acme', '198.51.100.200')
  expect(refused.status).toBe(429)
  const big = await books('big-corp', '198.51.100.200')
  expect(big.status).toBe(200)
  expect(big.headers.get('ratelimit-limit')).toBe('300')
})

it('a login is limited per address and per account', async () => {
  const login = (email: string, address: string) =>
    loginApp.handle(
      new Request('http://localhost/session/', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': address },
        body: JSON.stringify({ email, password: 'guess' }),
      }),
    )
  for (let i = 0; i < 5; i++)
    expect((await login('ann@example.com', `203.0.113.${i}`)).status).toBe(201)
  expect((await login('ANN@example.com', '203.0.113.99')).status).toBe(429)
  expect((await login('raj@example.com', '203.0.113.99')).status).toBe(201)
})
