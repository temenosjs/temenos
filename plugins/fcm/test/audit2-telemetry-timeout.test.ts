import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { metadataTokens, serviceAccountTokens } from '../src/auth'

const inits: (RequestInit | undefined)[] = []
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (_url: string, init?: RequestInit) => {
    inits.push(init)
    return Response.json({ access_token: 'token-1', expires_in: 3600 })
  }) as never)
})
afterAll(() => spy.mockRestore())

it('every call to the provider has a time limit, so one that hangs cannot hold a request or a job', async () => {
  await metadataTokens('http://metadata.test/token')()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  await serviceAccountTokens({
    client_email: 'library@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  })()
  expect(inits.length).toBeGreaterThan(0)
  for (const init of inits) expect(init?.signal).toBeInstanceOf(AbortSignal)
})
