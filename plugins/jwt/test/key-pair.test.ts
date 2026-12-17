// MICROSERVICES §7, M5 (ADR-116): one service signs in users with a key pair, the others verify
// its tokens through its JWKS and hold no secret that could sign one.
import { afterAll, describe, expect, it } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { createApp, routes } from 'temenos'
import { jwt, sign } from '../src'

const pem = (type: 'ed25519' | 'ec') => {
  const { privateKey, publicKey } =
    type === 'ed25519'
      ? generateKeyPairSync('ed25519')
      : generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}
const current = pem('ed25519')
const previous = pem('ec')

const me = routes('/me').get('/', ({ user }) => ({
  id: user.id,
  role: (user as { role?: string }).role,
}))

// the members service signs in users
const members = createApp({ service: { name: 'members' }, logger: { level: 'silent' } })
  .use(
    jwt({ privateKey: current.privateKey, previousKeys: [previous.publicKey], issuer: 'members' }),
  )
  .use(me)
members.listen(0)
const JWKS = `http://localhost:${members.server?.port}/.well-known/jwks.json`

// the loans service only verifies
const loans = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
  .use(jwt({ jwks: JWKS, issuer: 'members' }))
  .use(me)

afterAll(() => members.stop())

const call = (app: { handle(r: Request): Promise<Response> }, token: string) =>
  app.handle(new Request('http://localhost/me', { headers: { authorization: `Bearer ${token}` } }))

describe('jwt({ privateKey })', () => {
  it('publishes its public keys, current first, never the private one', async () => {
    const res = await fetch(JWKS)
    expect(res.status).toBe(200)
    const { keys } = (await res.json()) as { keys: Array<Record<string, string>> }
    expect(keys.map((k) => k.alg)).toEqual(['EdDSA', 'ES256'])
    expect(keys.every((k) => k.d === undefined && typeof k.kid === 'string')).toBe(true)
  })

  it('a token it signed logs the user in here and in another service', async () => {
    const token = await sign(
      { sub: 'm-1', role: 'librarian' },
      {
        privateKey: current.privateKey,
        issuer: 'members',
      },
    )
    expect(await (await call(members, token)).json()).toEqual({ id: 'm-1', role: 'librarian' })
    expect(await (await call(loans, token)).json()).toEqual({ id: 'm-1', role: 'librarian' })
  })

  it('accepts a token of the previous key while it runs out', async () => {
    const token = await sign({ sub: 'm-2' }, { privateKey: previous.privateKey, issuer: 'members' })
    expect((await call(loans, token)).status).toBe(200)
  })

  it('refuses a token of another key, and a shared-secret token', async () => {
    const stranger = await sign(
      { sub: 'm-3' },
      { privateKey: pem('ed25519').privateKey, issuer: 'members' },
    )
    expect((await call(loans, stranger)).status).toBe(401)
    const hs = await sign(
      { sub: 'm-3' },
      { secret: 'a-shared-secret-that-is-long-enough-1234', issuer: 'members' },
    )
    expect((await call(members, hs)).status).toBe(401)
  })

  it('takes a key with escaped newlines, as an env file holds it', async () => {
    const escaped = current.privateKey.replaceAll('\n', '\\n')
    const token = await sign({ sub: 'm-4' }, { privateKey: escaped, issuer: 'members' })
    expect((await call(loans, token)).status).toBe(200)
  })

  it('refuses two key sources at once', () => {
    expect(() => jwt({ privateKey: current.privateKey, secret: 'x'.repeat(40) })).toThrow(/one of/)
  })
  it('reads a jwks URL on first use, so the app loads without its environment', async () => {
    // tmn gen infra loads the app with no variables set: `${env.MEMBERS_URL}/...` is 'undefined/...'
    const app = createApp({ logger: { level: 'silent' } })
      .use(jwt({ jwks: 'undefined/.well-known/jwks.json' }))
      .use(routes('/me').get('/', ({ user }) => user.id))
    const token = await sign({ sub: 'm-5' }, { privateKey: current.privateKey, issuer: 'members' })
    const res = await app.handle(
      new Request('http://localhost/me', { headers: { authorization: `Bearer ${token}` } }),
    )
    // a wrong URL is the app's mistake: a 500 with the cause in the log, not "nobody is logged in"
    expect(res.status).toBe(500)
  })
})
