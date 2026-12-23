import { beforeAll, expect, it } from 'bun:test'
import { hashApiKey } from '@temenosjs/api-keys'
import { sign } from '@temenosjs/jwt'
import { eq } from 'drizzle-orm'
import { testApp } from 'temenos/testing'
import { borrow } from './client'
import { apiKeyRows, apiKeyService, app, cachedApp, db, forget, limited, sqlite } from './keys'
import { make, app as tenantApp } from './tenants'

let person = ''
beforeAll(async () => {
  sqlite.run(
    'CREATE TABLE api_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, start TEXT NOT NULL, key_hash TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL, scopes TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER)',
  )
  person = await sign(
    { sub: 'm-1', role: 'member' },
    { secret: 'only-for-this-example-0123456789-0123456789' },
  )
})

const call = (
  target: { handle(request: Request): Promise<Response> },
  path: string,
  credential: string,
  method = 'GET',
  body?: object,
) =>
  target.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    }),
  )

it('a person makes, sees and revokes a key; the key works within its scopes', async () => {
  const made = await call(app, '/api-keys', person, 'POST', {
    name: 'nightly report',
    scopes: ['loans:read'],
  })
  expect(made.status).toBe(201)
  const { id, key, ...rest } = (await made.json()) as { id: string; key: string }
  expect(rest as object).toEqual({ name: 'nightly report' })
  expect(key).toMatch(/^sk_live_[\w-]{43}$/)

  expect(await (await call(app, '/api-keys', person)).json()).toEqual([
    {
      id,
      name: 'nightly report',
      start: key.slice(0, 12),
      scopes: ['loans:read'],
      expiresAt: null,
    },
  ])
  expect(JSON.stringify(await db.select().from(apiKeyRows))).not.toContain(key)

  expect(await (await call(app, '/loans', key)).json()).toEqual([{ id: 1, memberId: 'm-1' }])
  const refused = await call(app, '/loans', key, 'POST', { bookId: 7 })
  expect(await refused.json()).toEqual({
    statusCode: 403,
    error: 'Forbidden',
    message: 'This API key needs the scope loans:write',
    code: 'MISSING_SCOPE',
    requestId: expect.any(String),
  })
  // a person has no scopes, and passes
  expect((await call(app, '/loans', person, 'POST', { bookId: 7 })).status).toBe(201)
  // a key cannot make keys
  const more = await call(app, '/api-keys', key, 'POST', { name: 'x', scopes: ['loans:write'] })
  expect(more.status).toBe(403)

  const header = await app.handle(
    new Request('http://localhost/loans', { headers: { 'x-api-key': key } }),
  )
  expect(header.status).toBe(200)
  expect((await call(app, `/api-keys/${id}`, person, 'DELETE')).ok).toBe(true)
  expect((await call(app, `/api-keys/${id}`, person, 'DELETE')).status).toBe(404)
  expect((await call(app, '/loans', key)).status).toBe(401)
})

it('an expired key is refused', async () => {
  const { id, key } = await apiKeyService.create('m-1', {
    name: 'old',
    scopes: ['loans:read'],
    days: 1,
  })
  expect((await call(app, '/loans', key)).status).toBe(200)
  await db
    .update(apiKeyRows)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(eq(apiKeyRows.id, id))
  expect((await call(app, '/loans', key)).status).toBe(401)
})

it('the cached lookup keeps the expiry and can forget a key', async () => {
  const { id, key } = await apiKeyService.create('m-1', {
    name: 'cached',
    scopes: ['loans:read'],
    days: 1,
  })
  expect((await call(cachedApp, '/loans', key)).status).toBe(200)
  await apiKeyService.revoke('m-1', id)
  expect((await call(cachedApp, '/loans', key)).status).toBe(200) // still cached
  await forget(hashApiKey(key))
  expect((await call(cachedApp, '/loans', key)).status).toBe(401)
})

it('each key has its own budget', async () => {
  const { key } = await apiKeyService.create('m-1', { name: 'l', scopes: ['loans:read'] })
  const answer = await call(limited, '/loans', key)
  expect(answer.headers.get('ratelimit-limit')).toBe('100')
})

it('a key works for its own branch, in its own environment', async () => {
  const key = make('kochi', 'test')
  expect(await (await call(tenantApp, '/branches/kochi/loans', key)).json()).toEqual({
    branch: 'kochi',
    test: true,
  })
  const other = await call(tenantApp, '/branches/pune/loans', key)
  expect(await other.json()).toMatchObject({ statusCode: 403, code: 'TENANT_MISMATCH' })
})

// #region test
it('a program borrows a book with its key', async () => {
  const t = testApp(app, { auth: 'real' }) // keep the real key check
  const { url } = await t.serve()
  const { key } = await apiKeyService.create('m-1', { name: 'kiosk', scopes: ['loans:write'] })
  process.env.LIBRARY_API_KEY = key
  expect(await borrow(url, 7)).toMatchObject({ bookId: 7, memberId: 'm-1' })
  await t.stop()
})
// #endregion test
