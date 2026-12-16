import { expect, it } from 'bun:test'
import { createApp, Mail, routes, Sms, t } from '../../src'
import * as testing from '../../src/testing'
import { type Override, testApp, testModule } from '../../src/testing'

it('exports exactly the public testing API (runtime values)', () => {
  expect(Object.keys(testing).sort()).toEqual([
    'memoryBroker',
    'memoryFlags',
    'memorySagaStore',
    'testApp',
    'testModule',
  ])
})

const app = createApp().use(
  routes('/loans').post('/', ({ body }) => ({ id: body.bookId }), {
    body: t.Object({ bookId: t.String() }),
  }),
)

it('overrides are checked against the contract', () => {
  const ok: Override = [Mail, { send: async () => undefined }]
  // @ts-expect-error a Mail override must implement send(message)
  const bad: Override = [Mail, { nope: true }]
  // @ts-expect-error the stub's send() takes an Sms message, not a Mail message
  const wrong: Override = [Mail, { send: async (m: { template: string }) => void m }]
  expect([ok, bad, wrong, Sms]).toHaveLength(4)
})

it('the client is typed from the app', async () => {
  const tt = testApp(app)
  const res = await tt.as('u1').loans.post({ bookId: 'b' })
  const id: string | undefined = res.data?.id
  expect(id).toBe('b')
  // @ts-expect-error unknown route
  tt.client.nothing
  testModule(routes('/x'))
})
