import { expect, it } from 'bun:test'
import { createApp, Mail, routes, Sms, t } from '../../src'
import * as testing from '../../src/testing'
import { fakeService, type Override, testApp, testModule, testSystem } from '../../src/testing'

it('exports exactly the public testing API (runtime values)', () => {
  expect(Object.keys(testing).sort()).toEqual([
    'fakeAi',
    'fakeService',
    'memoryBroker',
    'memoryFlags',
    'memoryNotificationStore',
    'memorySagaStore',
    'resetMetrics',
    'runSaga',
    'testApp',
    'testModule',
    'testSystem',
    'withEnv',
  ])
})

it('withEnv sets variables while load runs, then puts them back', async () => {
  process.env.WITH_ENV_KEPT = 'before'
  delete process.env.WITH_ENV_NEW
  const seen = await testing.withEnv({ WITH_ENV_KEPT: undefined, WITH_ENV_NEW: 'x' }, () => [
    process.env.WITH_ENV_KEPT,
    process.env.WITH_ENV_NEW,
  ])
  expect(seen).toEqual([undefined, 'x'])
  expect(process.env.WITH_ENV_KEPT).toBe('before')
  expect(process.env.WITH_ENV_NEW).toBeUndefined()
  await expect(
    testing.withEnv({ WITH_ENV_KEPT: 'during' }, async () => {
      throw new Error('import failed')
    }),
  ).rejects.toThrow('import failed')
  expect(process.env.WITH_ENV_KEPT).toBe('before')
  delete process.env.WITH_ENV_KEPT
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

it('a fake service is typed from the app it stands for', () => {
  const usage = () => {
    const fake = fakeService<typeof app>('catalog')
    fake.loans.post.returns({ id: 'b1' })
    fake.loans.post.returns(async (call) => ({ id: String(call.body) }))
    fake.loans.post.fails(409, { code: 'TAKEN' })
    // @ts-expect-error the answer must match the route's response
    fake.loans.post.returns({ id: 1 })
    // @ts-expect-error no such route
    fake.nothing.get.returns({})
    const calls: number = fake.loans.post.calls.length
    fake.restore()
    return calls
  }
  expect(typeof usage).toBe('function')
})

it('a test system has a typed test app per service', () => {
  const usage = async () => {
    const system = testSystem({ loans: app })
    await system.loans.as('m1').loans.post({ bookId: 'b' })
    system.faults.down('loans')
    // @ts-expect-error not a service of this system
    system.faults.down('catalog')
    // @ts-expect-error not a service of this system
    system.catalog
  }
  expect(typeof usage).toBe('function')
})
