import { describe, expect, it } from 'bun:test'
import { createApp, currentTenant, ForbiddenException, routes, tenantFromPath } from 'temenos'
import {
  type ApiKeyRecord,
  apiKeyOf,
  apiKeys,
  currentApiKey,
  generateApiKey,
  requireScope,
} from '../src'

type Env = { environment: 'test' | 'live' }
const store = new Map<string, ApiKeyRecord<Env>>()
const asked: { hash: string; prefix: string }[] = []
const issue = (prefix: string, record: ApiKeyRecord<Env>) => {
  const made = generateApiKey(prefix)
  store.set(made.hash, record)
  return made.key
}

const app = createApp({ logger: { level: 'silent' }, tenant: tenantFromPath('/v1/workspaces') })
  .use(
    apiKeys<Env>({
      prefix: ['sk', 'sk_test', 'sk_live'],
      find: (hash, { prefix }) => {
        asked.push({ hash, prefix })
        return store.get(hash)
      },
    }),
  )
  .use(
    routes('/v1')
      .get('/key', () => ({ key: currentApiKey<Env>(), tenant: currentTenant() }))
      .get('/workspaces/:ws/pages', ({ params }) => ({ ws: params.ws }), {
        guard: requireScope('pages:read'),
      })
      .post('/workspaces/:ws/pages', () => ({ ok: true }), {
        guard: [
          requireScope('pages:read', 'pages:write'),
          ({ user }) => {
            if (apiKeyOf<Env>(user)?.data?.environment === 'test')
              throw new ForbiddenException('Test keys cannot write')
          },
        ],
      }),
  )

const call = (path: string, key: string, method = 'GET') =>
  app.handle(
    new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${key}` } }),
  )

describe('several prefixes, and what a key carries', () => {
  it('accepts every prefix and tells find which one matched (the longest)', async () => {
    const live = issue('sk_live', { user: { id: 'u1' } })
    const test = issue('sk_test', { user: { id: 'u1' } })
    const plain = issue('sk', { user: { id: 'u1' } })
    asked.length = 0
    for (const key of [live, test, plain]) expect((await call('/v1/key', key)).status).toBe(200)
    expect(asked.map((a) => a.prefix)).toEqual(['sk_live', 'sk_test', 'sk'])
    expect((await call('/v1/key', generateApiKey('pk').key)).status).toBe(401)
  })

  it("currentApiKey() gives the prefix, id, tenant, scopes and data; the tenant is the request's", async () => {
    const key = issue('sk_live', {
      user: { id: 'u2' },
      id: 'key-7',
      tenant: 'acme',
      scopes: ['pages:read'],
      data: { environment: 'live' },
    })
    expect(await (await call('/v1/key', key)).json()).toEqual({
      key: {
        prefix: 'sk_live',
        id: 'key-7',
        tenant: 'acme',
        scopes: ['pages:read'],
        data: { environment: 'live' },
      },
      tenant: 'acme',
    })
  })

  it("requireScope() checks the key's scopes; the key's workspace must be the path's", async () => {
    const reader = issue('sk_live', {
      user: { id: 'u3' },
      tenant: 'acme',
      scopes: ['pages:read'],
      data: { environment: 'live' },
    })
    expect((await call('/v1/workspaces/acme/pages', reader)).status).toBe(200)
    const write = await call('/v1/workspaces/acme/pages', reader, 'POST')
    expect(write.status).toBe(403)
    expect(((await write.json()) as { code: string }).code).toBe('MISSING_SCOPE')
    const elsewhere = await call('/v1/workspaces/globex/pages', reader)
    expect(elsewhere.status).toBe(403)
    expect(((await elsewhere.json()) as { code: string }).code).toBe('TENANT_MISMATCH')
    const noScopes = issue('sk_live', { user: { id: 'u4' }, tenant: 'acme' })
    expect((await call('/v1/workspaces/acme/pages', noScopes)).status).toBe(403)
  })

  it('a guard reads the key with apiKeyOf(user)', async () => {
    const record = (environment: Env['environment']) => ({
      user: { id: 'u5' },
      tenant: 'acme',
      scopes: ['pages:read', 'pages:write'],
      data: { environment },
    })
    expect(
      (await call('/v1/workspaces/acme/pages', issue('sk_live', record('live')), 'POST')).status,
    ).toBe(201)
    expect(
      (await call('/v1/workspaces/acme/pages', issue('sk_test', record('test')), 'POST')).status,
    ).toBe(403)
  })

  it('refuses a prefix it cannot match safely', () => {
    expect(() => apiKeys({ find: () => null, prefix: [] })).toThrow(/at least one/)
    expect(() => apiKeys({ find: () => null, prefix: 'sk live' })).toThrow(/letters, digits/)
  })
})
