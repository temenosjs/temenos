import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test'
import { Sms } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { msg91 } from '../src'

const inits: (RequestInit | undefined)[] = []
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (_url: string, init?: RequestInit) => {
    inits.push(init)
    return Response.json({ type: 'success', message: 'id1' })
  }) as never)
})
afterAll(() => spy.mockRestore())

it('every call to the provider has a time limit, so one that hangs cannot hold a request or a job', async () => {
  process.env.MSG91_AUTH_KEY = 'authkey_secret'
  const { provider, stop } = await startProvider(
    msg91({ templates: { 'due-reminder': 'tpl_123' } }),
    Sms,
  )
  await provider.send({
    to: '+919876543210',
    template: 'due-reminder',
    variables: { title: 'Dune' },
  })
  await stop()
  expect(inits.length).toBeGreaterThan(0)
  for (const init of inits) expect(init?.signal).toBeInstanceOf(AbortSignal)
})
