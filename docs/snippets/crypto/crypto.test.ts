import { expect, it } from 'bun:test'
import { decrypt, encrypt } from 'temenos/crypto'
import { app, rotate } from './crypto'

const post = (path: string, body: object) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

it('the crypto guide behaves as written', async () => {
  await post('/members/', { email: 'ann@example.com', password: 'correct horse' })
  const ok = await post('/members/login', { email: 'ann@example.com', password: 'correct horse' })
  expect(((await ok.json()) as { token: string }).token).toBe('tok-ann@example.com')
  expect(
    (await post('/members/login', { email: 'ann@example.com', password: 'nope' })).status,
  ).toBe(401)
  expect((await post('/members/login', { email: 'who@example.com', password: 'x' })).status).toBe(
    401,
  )
})

it('rotation moves values to the new key', () => {
  const before = encrypt('one')
  const original = process.env.ENCRYPTION_KEY as string
  process.env.ENCRYPTION_KEYS_PREVIOUS = original
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64')
  try {
    const [after] = rotate([before]) as [string]
    expect(after).not.toBe(before)
    process.env.ENCRYPTION_KEYS_PREVIOUS = ''
    expect(decrypt(after)).toBe('one')
  } finally {
    process.env.ENCRYPTION_KEY = original
    delete process.env.ENCRYPTION_KEYS_PREVIOUS
  }
})
