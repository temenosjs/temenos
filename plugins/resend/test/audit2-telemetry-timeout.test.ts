import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test'
import { Mail } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { resend } from '../src'

const inits: (RequestInit | undefined)[] = []
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (_url: string, init?: RequestInit) => {
    inits.push(init)
    return Response.json({ id: 'mail_1' })
  }) as never)
})
afterAll(() => spy.mockRestore())

it('every call to the provider has a time limit, so one that hangs cannot hold a request or a job', async () => {
  process.env.RESEND_API_KEY = 're_secret'
  const { provider, stop } = await startProvider(
    resend({ from: 'Library <library@example.com>' }),
    Mail,
  )
  await provider.send({ to: ['asha@example.com'], subject: 'Due', text: 'Please return Dune.' })
  await stop()
  expect(inits.length).toBeGreaterThan(0)
  for (const init of inits) expect(init?.signal).toBeInstanceOf(AbortSignal)
})
