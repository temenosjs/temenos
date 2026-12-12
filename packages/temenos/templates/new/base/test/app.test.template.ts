import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'

// The app reads its settings when it is imported, so give it some first.
process.env.PORT ??= '3000'
// @if database=postgres
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@localhost:5432/{{dbname}}'
// @end
// @if database=mysql
process.env.DATABASE_URL ??= 'mysql://root:password@localhost:3306/{{dbname}}'
// @end
// @if database=sqlite
process.env.DATABASE_URL ??= 'file::memory:'
// @end
// @if auth=better-auth
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret-0123'
// @end
// @if auth=jwt
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-0123'
// @end
// @if mail=resend
process.env.MAIL_FROM ??= 'App <app@example.com>'
process.env.RESEND_API_KEY ??= 're_test'
// @end
const { app } = await import('../src/app')

it('answers /health', async () => {
  const t = testApp(app)
  const response = await t.request('/health')
  expect(response.status).toBe(200)
  await t.stop()
})
