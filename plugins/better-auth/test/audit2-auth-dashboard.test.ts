import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { admin, twoFactor } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements } from 'better-auth/plugins/admin/access'
import { createApp } from 'temenos'
import { betterAuth, type UserDashboardOptions } from '../src'

const PASSWORD = 'password1234'

// biome-ignore lint/suspicious/noExplicitAny: test reads arbitrary JSON
type Json = any

/** A library whose `support` role may edit users and end sessions, but not set passwords or roles. */
async function library(dashboard: UserDashboardOptions = {}) {
  const ac = createAccessControl(defaultStatements)
  const support = ac.newRole({
    user: ['list', 'create', 'update', 'get', 'ban', 'delete'],
    session: ['list', 'revoke'],
  })
  const auth = createAuth({
    database: new Database(':memory:'),
    emailAndPassword: { enabled: true, sendResetPassword: async () => {} },
    emailVerification: { sendVerificationEmail: async () => {} },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL: 'http://localhost',
    logger: { disabled: true },
    plugins: [
      admin({
        ac,
        roles: { admin: adminAc, support, user: ac.newRole({ user: [] }) },
        adminRoles: ['admin', 'support'],
      } as never),
      twoFactor(),
    ],
  } as never)
  const context = (await auth.$context) as Json
  await context.runMigrations()
  const app = createApp({ logger: { level: 'silent' } }).use(
    betterAuth(auth as never, { dashboard, rateLimit: false }),
  )
  const send = (path: string, method: string, cookie: string, body?: unknown) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          cookie,
          ...(body !== undefined && { 'content-type': 'application/json' }),
          'x-dashboard': '1',
          'sec-fetch-site': 'same-origin',
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    )
  const person = async (name: string, data: Record<string, unknown> = {}) => {
    const email = `${name.toLowerCase()}@example.com`
    const user = await context.internalAdapter.createUser({ name, email, emailVerified: true })
    await context.internalAdapter.linkAccount({
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: await context.password.hash(PASSWORD),
    })
    if (Object.keys(data).length > 0) await context.internalAdapter.updateUser(user.id, data)
    const res = await send('/api/auth/sign-in/email', 'POST', '', { email, password: PASSWORD })
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    return { id: String(user.id), cookie }
  }
  const api = async (cookie: string, path: string, method = 'GET', body?: unknown) => {
    const res = await send(`/admin/users/api${path}`, method, cookie, body)
    return { status: res.status, body: (await res.json().catch(() => null)) as Json }
  }
  const accountsOf = async (id: string) =>
    (await context.internalAdapter.findAccounts(id)) as { id: string }[]
  return { context, person, api, accountsOf }
}

describe('the rank rule of the user dashboard', () => {
  it('keeps an operator from changing a user who has rights the operator lacks', async () => {
    const { context, person, api, accountsOf } = await library()
    const ann = await person('Ann', { role: 'admin' })
    await context.internalAdapter.updateUser(ann.id, { twoFactorEnabled: true })
    const sam = await person('Sam', { role: 'support' })
    const [account] = await accountsOf(ann.id)
    const session = (await context.internalAdapter.listSessions(ann.id))[0]

    const tries: [string, string, unknown?][] = [
      [`/users/${ann.id}/actions/reset-two-factor`, 'POST', {}],
      [`/users/${ann.id}/accounts/${account?.id}`, 'DELETE'],
      [`/users/${ann.id}/sessions/${session.id}`, 'DELETE'],
      [`/users/${ann.id}/actions/sign-out`, 'POST', {}],
      [`/users/${ann.id}/actions/ban`, 'POST', {}],
      [`/users/${ann.id}/actions/unban`, 'POST', {}],
      [`/users/${ann.id}/actions/reset-mail`, 'POST', {}],
      [`/users/${ann.id}/actions/verification-mail`, 'POST', {}],
      [`/users/${ann.id}`, 'PATCH', { name: 'Changed' }],
      [`/users/${ann.id}`, 'DELETE'],
    ]
    for (const [path, method, body] of tries) {
      const res = await api(sam.cookie, path, method, body)
      expect([path, method, res.status, res.body?.code]).toEqual([
        path,
        method,
        403,
        'NOT_PERMITTED',
      ])
    }
    const after = await context.internalAdapter.findUserById(ann.id)
    expect(after).toMatchObject({ name: 'Ann', twoFactorEnabled: true })
    expect((await accountsOf(ann.id)).length).toBe(1)
    expect((await context.internalAdapter.listSessions(ann.id)).length).toBe(1)
    // the refusal says why
    const said = await api(sam.cookie, `/users/${ann.id}/actions/reset-two-factor`, 'POST', {})
    expect(said.body.message).toContain('rights your account does not have')
  })

  it('lets the same operator change users of the same or a lower rank, and themselves', async () => {
    const { person, api, accountsOf } = await library()
    const sam = await person('Sam', { role: 'support' })
    const kim = await person('Kim', { role: 'support' })
    const raj = await person('Raj')
    expect((await api(sam.cookie, `/users/${raj.id}`, 'PATCH', { name: 'Raj B' })).status).toBe(200)
    expect(
      (await api(sam.cookie, `/users/${raj.id}/actions/reset-two-factor`, 'POST', {})).status,
    ).toBe(200)
    const [account] = await accountsOf(raj.id)
    expect(
      (await api(sam.cookie, `/users/${raj.id}/accounts/${account?.id}`, 'DELETE')).status,
    ).toBe(200)
    expect((await api(sam.cookie, `/users/${kim.id}/actions/sign-out`, 'POST', {})).status).toBe(
      200,
    )
    expect((await api(sam.cookie, `/users/${sam.id}`, 'PATCH', { name: 'Sam B' })).status).toBe(200)
  })

  it('lets a full administrator change another administrator', async () => {
    const { person, api } = await library()
    const ann = await person('Ann', { role: 'admin' })
    const lee = await person('Lee', { role: 'admin' })
    expect(
      (await api(ann.cookie, `/users/${lee.id}/actions/reset-two-factor`, 'POST', {})).status,
    ).toBe(200)
    expect((await api(ann.cookie, `/users/${lee.id}`, 'PATCH', { name: 'Lee B' })).status).toBe(200)
  })
})

describe('names the dashboard is asked for', () => {
  it('answers 404 for a name that is not one of its own', async () => {
    const { person, api } = await library({ userData: { Loans: () => [{ title: 'Dune' }] } })
    const ann = await person('Ann', { role: 'admin' })
    expect((await api(ann.cookie, `/users/${ann.id}/app/Loans`)).status).toBe(200)
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect([name, (await api(ann.cookie, `/users/${ann.id}/app/${name}`)).status]).toEqual([
        name,
        404,
      ])
      expect([
        name,
        (await api(ann.cookie, `/users/${ann.id}/actions/${name}`, 'POST', {})).status,
      ]).toEqual([name, 404])
    }
  })
})
