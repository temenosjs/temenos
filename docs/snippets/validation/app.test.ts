import { expect, it } from 'bun:test'
import { app } from './app'

const post = (body: unknown) =>
  app.handle(
    new Request('http://localhost/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

it('trims text and strips unknown fields', async () => {
  const response = await post({
    name: '  Ann ',
    email: 'ann@example.com',
    password: ' x ',
    admin: true,
  })
  expect(await response.json()).toEqual({ name: 'Ann', email: 'ann@example.com', password: ' x ' })
})

it('lists every failing field in a 400', async () => {
  const response = await post({ name: 'ab', email: 'nope' })
  expect(response.status).toBe(400)
  const body = (await response.json()) as { code: string; fields: unknown[] }
  expect(body.code).toBe('VALIDATION_FAILED')
  expect(body.fields).toEqual([
    { path: 'name', message: 'Must be at least 3 characters' },
    { path: 'email', message: 'Must be a valid email address' },
    { path: 'password', message: 'Required' },
  ])
})
