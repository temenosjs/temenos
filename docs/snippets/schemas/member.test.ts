import { expect, it } from 'bun:test'
import { app, label, lateFee } from './member'

const post = (body: unknown) =>
  app.handle(
    new Request('http://localhost/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

it('normalizes the email and the phone number', async () => {
  const r = await post({ name: 'Ann', email: ' Ann@Example.com ', phone: '098765 43210' })
  expect(await r.json()).toEqual({ name: 'Ann', email: 'ann@example.com', phone: '+919876543210' })
})

it('rejects an invalid phone number', async () => {
  expect((await post({ name: 'Ann', email: 'a@b.co', phone: '123' })).status).toBe(400)
})

it('defaults the page and limit of a list', async () => {
  const r = await app.handle(new Request('http://localhost/loans'))
  expect(await r.json()).toEqual({ page: 1, limit: 20 })
})

it('converts and formats money', () => {
  expect(lateFee).toBe(250)
  expect(label).toBe('₹2.50')
})
