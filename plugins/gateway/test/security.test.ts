// Security review (ADR-146): what a gateway must not let through. An API key's limits hold in the
// services behind it, the key itself stays at the edge, and the services' operations routes are
// closed to outside calls whatever their path.
import { afterEach, describe, expect, it } from 'bun:test'
import {
  type ApiKeyRecord,
  currentApiKey,
  generateApiKey,
  hashApiKey,
  requireScope,
} from '@temenosjs/api-keys'
import { Auth, type AuthProvider, createApp, currentTenant, routes } from 'temenos'
import { service } from 'temenos/services'
import { testSystem } from 'temenos/testing'
import { gateway } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

const keys = new Map<string, ApiKeyRecord>()
const issue = (record: ApiKeyRecord) => {
  const made = generateApiKey('sk')
  keys.set(made.hash, record)
  return made.key
}

function loansApp() {
  return createApp({
    service: { name: 'loans' },
    logger: { level: 'silent' },
    ops: { health: { path: '/up' }, ready: { path: '/status/ready' }, metrics: { path: '/_m' } },
  }).use(
    routes('/loans')
      .get('/key', ({ request }) => ({
        key: currentApiKey(),
        tenant: currentTenant(),
        apiKeyHeader: request.headers.get('x-api-key'),
      }))
      .post('/', () => ({ ok: true }), { guard: requireScope('loans:write') }),
  )
}
type LoansApp = ReturnType<typeof loansApp>
const loans = service<LoansApp>('loans', { retry: false, breaker: false })

/** A service that is called with the key's user and calls loans on in turn. */
function membersApp() {
  return createApp({ service: { name: 'members' }, logger: { level: 'silent' } }).use(
    routes('/members').post('/borrow', async () => {
      const { data, error } = await loans.loans.post()
      if (error) return { status: error.status, code: (error.value as Json).code }
      return { status: 200, data }
    }),
  )
}

function gatewayApp() {
  return createApp({ service: { name: 'gateway' }, logger: { level: 'silent' } }).use(
    gateway({ routes: { '/loans': 'loans', '/members': 'members' } }),
  )
}

/**
 * The gateway's login, as `apiKeys()` answers it: testSystem puts its fake login on every service,
 * so the gateway gets this one instead. It keeps the key on the user exactly where the plugin does.
 */
const keyLogin: AuthProvider = {
  async getSession(request) {
    const given =
      request.headers.get('x-api-key') ??
      request.headers.get('authorization')?.replace(/^Bearer /, '')
    const record = given ? keys.get(hashApiKey(given)) : undefined
    if (!record) return null
    const user = { ...record.user }
    Object.defineProperty(user, Symbol.for('temenos.apiKey'), {
      value: Object.freeze({
        prefix: 'sk',
        id: record.id ?? null,
        tenant: record.tenant ?? null,
        scopes: Object.freeze([...(record.scopes ?? [])]),
        data: record.data,
      }),
      enumerable: false,
    })
    return { user, tenant: record.tenant ?? null }
  },
  cookieBased: false,
}

const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

async function system() {
  const s = testSystem(
    { gateway: gatewayApp(), loans: loansApp(), members: membersApp() },
    { overrides: { gateway: [[Auth, keyLogin]] } },
  )
  stops.push(() => s.stop())
  await s.ready()
  return s
}

describe("an API key's limits hold behind the gateway", () => {
  it('a key without the scope is refused by the service, as it would be at the edge', async () => {
    const s = await system()
    const reader = issue({ user: { id: 'm1' }, scopes: ['loans:read'] })
    const writer = issue({ user: { id: 'm1' }, scopes: ['loans:read', 'loans:write'] })
    const as = (key: string) => ({ method: 'POST', headers: { authorization: `Bearer ${key}` } })
    const refused = await s.gateway.request('/loans/loans', as(reader))
    expect(refused.status).toBe(403)
    expect(((await refused.json()) as Json).code).toBe('MISSING_SCOPE')
    expect((await s.gateway.request('/loans/loans', as(writer))).status).toBe(201)
  })

  it('and on the next hop: a service calling another for that user passes the key on', async () => {
    const s = await system()
    const reader = issue({ user: { id: 'm1' }, scopes: ['loans:read'] })
    const res = await s.gateway.request('/members/members/borrow', {
      method: 'POST',
      headers: { 'x-api-key': reader },
    })
    expect(await res.json()).toEqual({ status: 403, code: 'MISSING_SCOPE' })
  })

  it('the service sees the same key (prefix, id, tenant, scopes), but never the key itself', async () => {
    const s = await system()
    const key = issue({ user: { id: 'm2' }, id: 'k-7', tenant: 'acme', scopes: ['loans:read'] })
    const res = await s.gateway.request('/loans/loans/key', { headers: { 'x-api-key': key } })
    expect(await res.json()).toEqual({
      key: { prefix: 'sk', id: 'k-7', tenant: 'acme', scopes: ['loans:read'] },
      tenant: 'acme',
      apiKeyHeader: null,
    })
  })
})

describe("the services' operations routes", () => {
  it('are closed to calls through the gateway on any path; open inside the network', async () => {
    const s = await system()
    for (const path of ['/loans/up', '/loans/status/ready', '/loans/_m']) {
      expect([path, (await s.gateway.request(path)).status]).toEqual([path, 404])
    }
    for (const path of ['/up', '/status/ready', '/_m']) {
      expect([path, (await s.loans.request(path)).status]).toEqual([path, 200])
    }
  })
})
