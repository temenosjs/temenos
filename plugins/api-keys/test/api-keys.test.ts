import { describe, expect, it } from 'bun:test'
import { createApp, currentUser, routes } from 'temenos'
import { type ApiKeyRecord, apiKeys, generateApiKey, hashApiKey } from '../src'

const store = new Map<string, ApiKeyRecord>()
const lookups: string[] = []
const issue = (record: ApiKeyRecord, prefix?: string) => {
  const made = generateApiKey(prefix)
  store.set(made.hash, record)
  return made.key
}

const app = createApp({ logger: { level: 'silent' } })
  .use(
    apiKeys({
      find: (hash) => {
        lookups.push(hash)
        if (hash === hashApiKey('tmn_broken')) throw new Error('database is down')
        return store.get(hash)
      },
    }),
  )
  .use(
    routes('/members')
      .get('/me', ({ user }) => ({ id: user.id }))
      .get('/admin', () => ({ ok: true }), { role: 'admin' as never })
      .get('/who', () => ({ who: currentUser()?.id ?? null }), { public: true })
      .post('/note', () => ({ ok: true })),
  )

const call = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.handle(new Request(`http://localhost${path}`, { method, headers }))

describe('@temenosjs/api-keys', () => {
  it('generates a prefixed key and a hash that is not the key', () => {
    const { key, hash } = generateApiKey()
    expect(key).toMatch(/^tmn_[A-Za-z0-9_-]{43}$/)
    expect(hash).toBe(hashApiKey(key))
    expect(hash).toHaveLength(64)
    expect(hash).not.toContain(key)
    expect(generateApiKey().key).not.toBe(key)
    expect(generateApiKey('lib').key.startsWith('lib_')).toBe(true)
  })

  it('a known key logs in, from Authorization: Bearer or X-API-Key', async () => {
    const key = issue({ user: { id: 'svc-1', role: 'admin' } as never })
    for (const headers of [{ authorization: `Bearer ${key}` }, { 'x-api-key': key }]) {
      expect(await (await call('/members/me', headers)).json()).toEqual({ id: 'svc-1' })
      expect((await call('/members/admin', headers)).status).toBe(200)
    }
    expect(await (await call('/members/who', { 'x-api-key': key })).json()).toEqual({
      who: 'svc-1',
    })
  })

  it('a record whose user has no id logs nobody in', async () => {
    for (const user of [{}, { id: '' }, { id: 7 }]) {
      const key = issue({ user: user as never })
      expect((await call('/members/me', { 'x-api-key': key })).status).toBe(401)
    }
  })

  it('no key, an unknown key and a wrongly prefixed key are 401 (the last without a lookup)', async () => {
    expect((await call('/members/me')).status).toBe(401)
    expect((await call('/members/me', { 'x-api-key': generateApiKey().key })).status).toBe(401)
    lookups.length = 0
    expect((await call('/members/me', { authorization: 'Bearer not-a-key' })).status).toBe(401)
    expect(lookups).toEqual([])
  })

  it('a role route refuses a key whose user lacks the role', async () => {
    const key = issue({ user: { id: 'svc-2', role: 'member' } as never })
    expect((await call('/members/admin', { 'x-api-key': key })).status).toBe(403)
  })

  it('an expired key is refused, a future expiry is fine', async () => {
    const old = issue({ user: { id: 'a' }, expiresAt: Date.now() - 1000 })
    const later = issue({ user: { id: 'b' }, expiresAt: new Date(Date.now() + 60_000) })
    expect((await call('/members/me', { 'x-api-key': old })).status).toBe(401)
    expect((await call('/members/me', { 'x-api-key': later })).status).toBe(200)
  })

  it('a lookup that throws logs nobody in (401, not 500)', async () => {
    expect((await call('/members/me', { 'x-api-key': 'tmn_broken' })).status).toBe(401)
  })

  it('looks the key up by its hash, never by the key', async () => {
    const key = issue({ user: { id: 'c' } })
    lookups.length = 0
    await call('/members/me', { 'x-api-key': key })
    expect(lookups).toEqual([hashApiKey(key)])
  })

  it('is not a cookie session: a cross-site POST with a key is not blocked by CSRF', async () => {
    const key = issue({ user: { id: 'd' } })
    const res = await call(
      '/members/note',
      { 'x-api-key': key, origin: 'https://other.example', cookie: 'x=1' },
      'POST',
    )
    expect(res.status).toBe(201)
  })

  it('a custom prefix', async () => {
    const custom = createApp({ logger: { level: 'silent' } })
      .use(apiKeys({ prefix: 'lib', find: (h) => store.get(h) }))
      .use(routes('/m').get('/me', ({ user }) => ({ id: user.id })))
    const key = issue({ user: { id: 'e' } }, 'lib')
    expect(
      (await custom.handle(new Request('http://localhost/m/me', { headers: { 'x-api-key': key } })))
        .status,
    ).toBe(200)
  })
})
