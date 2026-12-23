import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test'
import { Sms } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { twilio } from '../src'

const inits: (RequestInit | undefined)[] = []
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (_url: string, init?: RequestInit) => {
    inits.push(init)
    return Response.json({ sid: 'SM1' }, { status: 201 })
  }) as never)
})
afterAll(() => spy.mockRestore())

it('every call to the provider has a time limit, so one that hangs cannot hold a request or a job', async () => {
  process.env.TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000000'
  process.env.TWILIO_AUTH_TOKEN = 'tok_secret'
  const { provider, stop } = await startProvider(
    twilio({ from: '+15005550006', templates: { 'due-reminder': 'Return {{title}} by Friday.' } }),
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
