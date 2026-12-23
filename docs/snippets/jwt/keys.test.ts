import { afterAll, beforeAll, expect, it } from 'bun:test'
import { sign } from '@temenosjs/jwt'

let server: ReturnType<typeof Bun.serve>
let apps: typeof import('./keys')

beforeAll(async () => {
  server = Bun.serve({ port: 0, fetch: (request) => apps.membersApp.handle(request) })
  process.env.MEMBERS_URL = `http://localhost:${server.port}`
  apps = await import('./keys')
})
afterAll(() => server.stop(true))

it('one app signs, the other verifies, and an old key still works', async () => {
  const loans = (token: string) =>
    apps.loansApp.handle(
      new Request('http://localhost/loans', { headers: { authorization: `Bearer ${token}` } }),
    )
  const answer = await apps.membersApp.handle(
    new Request('http://localhost/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'm-1' }),
    }),
  )
  const { token } = (await answer.json()) as { token: string }
  expect(await (await loans(token)).json()).toEqual({ memberId: 'm-1', loans: [] })

  const before = await sign({ sub: 'm-2' }, { privateKey: apps.old.privateKey, issuer: 'members' })
  expect((await loans(before)).status).toBe(200)

  const jwks = (await (await fetch(`${process.env.MEMBERS_URL}/.well-known/jwks.json`)).json()) as {
    keys: Record<string, string>[]
  }
  expect(jwks.keys).toHaveLength(2)
  expect(jwks.keys.every((k) => !('d' in k))).toBe(true)
})
