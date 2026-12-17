// ADR-121: the tenant travels with service calls and broker messages, signed, so a multi-tenant
// system's other services work for the same tenant as the request that started the work.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  Broker,
  createApp,
  currentTenant,
  emit,
  event,
  on,
  routes,
  t,
  tenantFromHeader,
} from '../src'
import { service } from '../src/services'
import { forgetService } from '../src/services/registry'
import { MESSAGE_TENANT_HEADER } from '../src/services/token'
import { memoryBroker, testApp, testSystem } from '../src/testing'

const MemberJoined = event('tenant-test.member-joined', t.Object({ memberId: t.String() }), {
  version: 1,
})

const saved = process.env.SERVICE_SECRET
beforeEach(() => {
  process.env.SERVICE_SECRET = 'one-long-random-secret-shared-by-the-system'
})
const stops: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  if (saved === undefined) delete process.env.SERVICE_SECRET
  else process.env.SERVICE_SECRET = saved
  forgetService('accounts')
})

function messaging() {
  const broker = memoryBroker()
  const seen: Array<string | null> = []
  const members = testApp(
    createApp({
      service: { name: 'members' },
      tenant: tenantFromHeader(),
      logger: { level: 'silent' },
    }).use(
      routes('/members', { public: true }).post('/', () => {
        emit(MemberJoined, { memberId: 'm-1' })
        return 'ok'
      }),
    ),
    { overrides: [[Broker, broker]] },
  )
  const fines = testApp(
    createApp({ service: { name: 'fines' }, logger: { level: 'silent' } }).use(
      on(MemberJoined, async function openAccount() {
        seen.push(currentTenant())
      }),
    ),
    { overrides: [[Broker, broker]] },
  )
  stops.push(
    () => members.stop(),
    () => fines.stop(),
  )
  const run = async (tenant?: string) => {
    await fines.ready()
    await members.request('/members', {
      method: 'POST',
      headers: tenant ? { 'x-tenant-id': tenant } : {},
    })
    for (let i = 0; i < 3; i++) {
      await members.events.flush()
      await broker.settle()
      await fines.events.flush()
    }
  }
  return { broker, seen, run }
}

describe('the tenant of a message', () => {
  it('reaches the consumer, signed, when the system has a secret', async () => {
    const s = messaging()
    await s.run('acme')
    expect(s.seen).toEqual(['acme'])
    const header = s.broker.published('tenant-test.member-joined.v1')[0]?.headers[
      MESSAGE_TENANT_HEADER
    ]
    expect(header?.startsWith('acme.')).toBe(true)
  })

  it('is left out for work without a tenant', async () => {
    const s = messaging()
    await s.run()
    expect(s.seen).toEqual([null])
    expect(s.broker.published()[0]?.headers[MESSAGE_TENANT_HEADER]).toBeUndefined()
  })

  it('travels unsigned without a secret', async () => {
    delete process.env.SERVICE_SECRET
    const s = messaging()
    await s.run('acme')
    expect(s.seen).toEqual(['acme'])
    expect(s.broker.published()[0]?.headers[MESSAGE_TENANT_HEADER]).toBe('acme')
  })

  it('sends a message whose tenant was changed to the dead-letter queue, never runs it', async () => {
    const s = messaging()
    const publish = s.broker.publish.bind(s.broker)
    s.broker.publish = async (message) => {
      const [, signature] = String(message.headers[MESSAGE_TENANT_HEADER]).split('.')
      return publish({
        ...message,
        headers: { ...message.headers, [MESSAGE_TENANT_HEADER]: `globex.${signature}` },
      })
    }
    await s.run('acme')
    expect(s.seen).toEqual([])
    const [letter] = await s.broker.deadLetters.list()
    expect(letter?.reason).toContain('tenant')
  })
})

function accountsApp() {
  return createApp({
    service: { name: 'accounts' },
    // a header naming another tenant must not win over the caller's signed one
    tenant: tenantFromHeader(),
    logger: { level: 'silent' },
  }).use(
    routes('/internal/balance', { internal: true }).get('/', () => ({ tenant: currentTenant() })),
  )
}
type AccountsApp = ReturnType<typeof accountsApp>

const accounts = service<AccountsApp>('accounts', { breaker: false })

function loansApp() {
  return createApp({
    service: { name: 'loans' },
    tenant: tenantFromHeader(),
    logger: { level: 'silent' },
  }).use(
    routes('/loans', { public: true }).get('/', async () => {
      const { data, error } = await accounts.internal.balance.get({
        headers: { 'x-tenant-id': 'globex' },
      })
      if (error) throw error
      return { mine: currentTenant(), theirs: data.tenant }
    }),
  )
}

describe('the tenant of a service call', () => {
  it("goes in the signed token, and the callee works for the caller's tenant", async () => {
    const s = testSystem({ accounts: accountsApp(), loans: loansApp() })
    stops.push(() => s.stop())
    await s.ready()
    const res = await s.loans.client.loans.get({ headers: { 'x-tenant-id': 'acme' } })
    expect(res.data).toEqual({ mine: 'acme', theirs: 'acme' })
  })

  it('leaves the callee to find its own tenant when the caller has none', async () => {
    const s = testSystem({ accounts: accountsApp(), loans: loansApp() })
    stops.push(() => s.stop())
    await s.ready()
    const res = await s.loans.client.loans.get()
    expect(res.data).toEqual({ mine: null, theirs: 'globex' })
  })
})
