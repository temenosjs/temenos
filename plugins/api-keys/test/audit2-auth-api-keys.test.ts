import { describe, expect, it } from 'bun:test'
import { Auth, createApp, definePlugin, routes } from 'temenos'
import { type ApiKeyRecord, apiKeys, generateApiKey } from '../src'

const store = new Map<string, ApiKeyRecord>()
const issue = (record: ApiKeyRecord) => {
  const made = generateApiKey()
  store.set(made.hash, record)
  return made.key
}

/** A second provider, as a token plugin would be: it knows one bearer token. */
const tokens = definePlugin({
  name: 'tokens',
  temenos: '^1',
  provides: Auth,
  setup: ({ provide }) =>
    provide(Auth, {
      async getSession(request) {
        return request.headers.get('authorization') === 'Bearer member-token'
          ? { user: { id: 'member-1' } }
          : null
      },
      cookieBased: false,
    }),
})

const app = createApp({ logger: { level: 'silent' } })
  .use(tokens())
  .use(apiKeys({ find: (hash) => store.get(hash) }))
  .use(routes('/members').get('/me', ({ user }) => ({ id: user.id })))

const call = (headers: Record<string, string>) =>
  app.handle(new Request('http://localhost/members/me', { headers }))
const who = async (headers: Record<string, string>) => {
  const res = await call(headers)
  return res.status === 200 ? ((await res.json()) as { id: string }).id : res.status
}

describe('a key that cannot be told to be valid', () => {
  it('treats an expiresAt that is not a readable date as expired', async () => {
    for (const expiresAt of ['not-a-date', '', new Date(Number.NaN), Number.NaN, {}, true]) {
      const key = issue({ user: { id: 'robot' }, expiresAt: expiresAt as never })
      expect([String(expiresAt), await who({ 'x-api-key': key })]).toEqual([String(expiresAt), 401])
    }
  })

  it('still takes a date, a number of milliseconds and a readable date string', async () => {
    const later = Date.now() + 60_000
    for (const expiresAt of [
      later,
      new Date(later),
      new Date(later).toISOString(),
      null,
      undefined,
    ])
      expect(
        await who({ 'x-api-key': issue({ user: { id: 'robot' }, expiresAt: expiresAt as never }) }),
      ).toBe('robot')
    expect(
      await who({ 'x-api-key': issue({ user: { id: 'robot' }, expiresAt: Date.now() - 1 }) }),
    ).toBe(401)
  })
})

describe('X-API-Key beside another credential', () => {
  it('lets the other provider answer when no key is sent', async () => {
    expect(await who({ authorization: 'Bearer member-token' })).toBe('member-1')
  })

  it('answers any X-API-Key alone, also beside a bearer token of another provider', async () => {
    const key = issue({ user: { id: 'robot' } })
    expect(await who({ authorization: 'Bearer member-token', 'x-api-key': key })).toBe('robot')
    expect(await who({ authorization: 'Bearer member-token', 'x-api-key': 'tmn_unknown' })).toBe(
      401,
    )
    expect(await who({ authorization: 'Bearer member-token', 'x-api-key': 'anything' })).toBe(401)
  })

  it('reads a bearer key before X-API-Key', async () => {
    const first = issue({ user: { id: 'robot-1' } })
    const second = issue({ user: { id: 'robot-2' } })
    expect(await who({ authorization: `Bearer ${first}`, 'x-api-key': second })).toBe('robot-1')
    expect(await who({ authorization: 'Bearer tmn_unknown', 'x-api-key': second })).toBe(401)
  })
})
