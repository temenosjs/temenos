import { expect, it } from 'bun:test'

it('reads typed values from the environment', async () => {
  process.env.DATABASE_URL = 'postgres://localhost/library'
  process.env.CORS_ORIGINS = 'https://a.example.com, https://b.example.com'
  process.env.BETTER_AUTH_SECRET = 'z'.repeat(32)
  process.env.PORT = ''
  const { env } = await import('./env')
  expect(env.PORT).toBe(3000)
  expect(env.CORS_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com'])
  expect(Object.keys(env)).not.toContain('BETTER_AUTH_SECRET')
})
