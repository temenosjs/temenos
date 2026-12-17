import { expect, it } from 'bun:test'
// @if service=yes
import { Broker } from 'temenos'
import { memoryBroker, testApp } from 'temenos/testing'
// @else
import { testApp } from 'temenos/testing'
// @end

// The app reads its settings when it is imported, so give it some first.
process.env.PORT ??= '3000'
// @if database=postgres
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@localhost:5432/{{dbname}}_test'
// @end
// @if database=mysql
process.env.DATABASE_URL ??= 'mysql://root:password@localhost:3306/{{dbname}}_test'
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
// @if broker=postgres
process.env.BROKER_DATABASE_URL ??= 'postgres://postgres:postgres@localhost:5432/broker'
// @end
// @if mail=resend
process.env.MAIL_FROM ??= 'App <app@example.com>'
process.env.RESEND_API_KEY ??= 're_test'
// @end
const { app } = await import('../src/app')

it('answers /health', async () => {
  // @if service=yes
  // the other services are not running in a test: messages go through a broker in memory
  const t = testApp(app, { overrides: [[Broker, memoryBroker()]] })
  // @else
  const t = testApp(app)
  // @end
  const response = await t.request('/health')
  expect(response.status).toBe(200)
  await t.stop()
})
