import { describe, expect, it } from 'bun:test'
import {
  createApp,
  currentTenant,
  requireTenant,
  routes,
  tenantFromHeader,
  tenantFromSubdomain,
  tenantFromUser,
  withTenant,
} from '../src'
import { runWithContext } from '../src/context'
import { testApp } from '../src/testing'

const call = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  url: string,
  headers = {},
) => app.handle(new Request(url, { headers }))

const whoami = routes('/me').get('/', () => ({ tenant: currentTenant() }), { public: true })

describe('currentTenant, withTenant and requireTenant', () => {
  it('currentTenant() is null outside a request, withTenant() sets it for one run', () => {
    expect(currentTenant()).toBeNull()
    runWithContext({ requestId: 'r1' }, () => {
      expect(currentTenant()).toBeNull()
      expect(withTenant('acme', () => currentTenant())).toBe('acme')
      expect(currentTenant()).toBeNull()
    })
  })

  it('withTenant() works for async code and nests', async () => {
    await runWithContext({ requestId: 'r1' }, async () => {
      const seen = await withTenant('a', async () => {
        await Bun.sleep(5)
        return [
          currentTenant(),
          await withTenant('b', async () => currentTenant()),
          currentTenant(),
        ]
      })
      expect(seen).toEqual(['a', 'b', 'a'])
    })
  })

  it('withTenant() rejects an id that is not a plain identifier', () => {
    runWithContext({ requestId: 'r1' }, () => {
      for (const bad of ['', 'a b', 'x;drop', 'a'.repeat(65), '../x', 'ünï'])
        expect(() => withTenant(bad, () => 1)).toThrow('tenant id')
    })
  })

  it('requireTenant() answers 400 TENANT_REQUIRED without one', () => {
    runWithContext({ requestId: 'r1' }, () => {
      expect(() => requireTenant()).toThrow(
        expect.objectContaining({ status: 400, code: 'TENANT_REQUIRED' }),
      )
      expect(withTenant('acme', () => requireTenant())).toBe('acme')
    })
  })
})

describe('createApp({ tenant })', () => {
  it('reads the tenant from a header', async () => {
    const app = createApp({ tenant: tenantFromHeader('x-tenant') }).use(whoami)
    expect(await (await call(app, 'http://localhost/me', { 'x-tenant': 'acme' })).json()).toEqual({
      tenant: 'acme',
    })
    expect(await (await call(app, 'http://localhost/me')).json()).toEqual({ tenant: null })
  })

  it('a header that is not a valid tenant id is 400 INVALID_TENANT', async () => {
    const app = createApp({ tenant: tenantFromHeader() }).use(whoami)
    const res = await call(app, 'http://localhost/me', { 'x-tenant-id': 'a;b' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'INVALID_TENANT' })
  })

  it('reads the tenant from the subdomain', async () => {
    const app = createApp({ tenant: tenantFromSubdomain({ base: 'library.example.com' }) }).use(
      whoami,
    )
    expect(await (await call(app, 'http://acme.library.example.com/me')).json()).toEqual({
      tenant: 'acme',
    })
    expect(await (await call(app, 'http://library.example.com/me')).json()).toEqual({
      tenant: null,
    })
    expect(await (await call(app, 'http://other.com/me')).json()).toEqual({ tenant: null })
  })

  it('reads the tenant from the logged-in user', async () => {
    const app = createApp({ tenant: tenantFromUser('orgId') }).use(whoami)
    const t = testApp(app)
    expect((await t.as({ id: 'u1', orgId: 'north' } as never).me.get()).data).toEqual({
      tenant: 'north',
    })
    expect((await t.as({ id: 'u2' }).me.get()).data).toEqual({ tenant: null })
  })

  it('takes any function, sync or async, and a null answer means no tenant', async () => {
    const app = createApp({
      tenant: async (request) => new URL(request.url).searchParams.get('t') ?? null,
    }).use(whoami)
    expect(await (await call(app, 'http://localhost/me?t=zed')).json()).toEqual({ tenant: 'zed' })
    expect(await (await call(app, 'http://localhost/me')).json()).toEqual({ tenant: null })
  })

  it('every request has its own tenant, also when they overlap', async () => {
    const slow = routes('/slow').get(
      '/',
      async () => {
        await Bun.sleep(20)
        return { tenant: currentTenant() }
      },
      { public: true },
    )
    const app = createApp({ tenant: tenantFromHeader('x-tenant') }).use(slow)
    const answers = await Promise.all(
      ['a', 'b', 'c', 'd'].map(async (id) =>
        (await call(app, 'http://localhost/slow', { 'x-tenant': id })).json(),
      ),
    )
    expect(answers).toEqual([{ tenant: 'a' }, { tenant: 'b' }, { tenant: 'c' }, { tenant: 'd' }])
  })
})
