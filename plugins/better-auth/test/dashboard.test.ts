import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { betterAuth as createAuth } from 'better-auth'
import { admin, emailOTP, organization, twoFactor } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements } from 'better-auth/plugins/admin/access'
import { createApp, definePlugin, type LogRecord, routes, setLogLevel } from 'temenos'
import { betterAuth, type UserDashboardOptions } from '../src'
import { adminCommand } from '../src/dashboard/command'

const PASSWORD = 'password1234'
const PATH = '/admin/users'

// biome-ignore lint/suspicious/noExplicitAny: Better Auth's own options, varied by each test
type Options = Record<string, any>
// biome-ignore lint/suspicious/noExplicitAny: test reads arbitrary JSON
type Json = any

async function library(options: Options = {}, dashboard: boolean | UserDashboardOptions = true) {
  const auth = createAuth({
    appName: 'City Library',
    database: new Database(':memory:'),
    emailAndPassword: { enabled: true },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL: 'http://localhost',
    plugins: [admin(), organization(), twoFactor()],
    ...options,
  } as never)
  const context = (await auth.$context) as Json
  await context.runMigrations()
  const app = createApp({ logger: { level: 'silent' }, docs: { enabled: true } })
    .use(betterAuth(auth as never, { dashboard, rateLimit: false }))
    .use(routes('/loans').get('/', () => []))
  const send = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const { cookie, ...rest } = init
    return app.handle(
      new Request(`http://localhost${path}`, {
        ...rest,
        headers: {
          ...(cookie && { cookie }),
          ...(rest.body !== undefined && { 'content-type': 'application/json' }),
          'x-dashboard': '1',
          'sec-fetch-site': 'same-origin',
          ...(rest.headers as Record<string, string>),
        },
      }),
    )
  }
  /** An account made the way the app would, with its session cookie. */
  const person = async (name: string, data: Options = {}) => {
    const email = `${name.toLowerCase()}@example.com`
    const user = await context.internalAdapter.createUser({ name, email, emailVerified: true })
    await context.internalAdapter.linkAccount({
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: await context.password.hash(PASSWORD),
      accessToken: 'ACCESS-TOKEN',
    })
    if (Object.keys(data).length > 0) await context.internalAdapter.updateUser(user.id, data)
    const res = await send('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email, password: PASSWORD }),
    })
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    return { id: String(user.id), email, cookie }
  }
  const api = async (cookie: string, path: string, method = 'GET', body?: unknown) => {
    const res = await send(`${PATH}/api${path}`, {
      method,
      cookie,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    return { status: res.status, body: (await res.json()) as Json }
  }
  return { auth, context, app, send, person, api }
}

describe('the dashboard is closed', () => {
  it('is not served unless switched on', async () => {
    const { send, person } = await library({}, false)
    const ann = await person('Ann', { role: 'admin' })
    expect((await send(PATH, { cookie: ann.cookie })).status).toBe(404)
    expect((await send(`${PATH}/api/users`, { cookie: ann.cookie })).status).toBe(404)
  })

  it('refuses a visitor, and a user who is not an administrator, on every API route', async () => {
    const { app, person, api, send } = await library()
    const raj = await person('Raj')
    const found = (app as unknown as { routes: { method: string; path: string }[] }).routes
      .filter((r) => r.path.startsWith(`${PATH}/api/`) && !r.path.endsWith('/session'))
      .map((r) => ({ method: r.method, path: r.path.slice(`${PATH}/api`.length) }))
    expect(found.length).toBeGreaterThan(10)
    for (const { method, path } of found) {
      const url = path.replace(':action', 'ban').replace(/:(\w+)/g, raj.id)
      const body =
        method === 'POST' || method === 'PATCH' ? { email: 'a@b.co', name: 'x' } : undefined
      expect([url, (await api('', url, method, body)).status]).toEqual([url, 401])
      expect([url, (await api(raj.cookie, url, method, body)).status]).toEqual([url, 403])
    }
    expect((await api('', '/session')).body).toMatchObject({ state: 'signed-out' })
    const denied = await api(raj.cookie, '/session')
    expect(denied.body).toMatchObject({ state: 'denied', me: { email: 'raj@example.com' } })
    expect(denied.body.fields).toBeUndefined()
    // the page itself holds no data
    expect((await send(PATH)).status).toBe(200)
  })

  it('answers only its own page: another origin is refused even with the cookie', async () => {
    const { person, send } = await library()
    const { cookie } = await person('Ann', { role: 'admin' })
    const from = (headers: Record<string, string>) =>
      send(`${PATH}/api/users`, { cookie, headers }).then((r) => r.status)
    expect(await from({})).toBe(200)
    expect(await from({ 'sec-fetch-site': 'cross-site' })).toBe(403)
    expect(await from({ 'sec-fetch-site': 'same-site' })).toBe(403)
    expect(await from({ 'x-dashboard': '' })).toBe(403)
  })

  it('an administrator whose session was ended is out at once', async () => {
    const { person, api, context } = await library({
      session: { cookieCache: { enabled: true, maxAge: 300 } },
    })
    const ann = await person('Ann', { role: 'admin' })
    expect((await api(ann.cookie, '/users')).status).toBe(200)
    await context.internalAdapter.deleteUserSessions(ann.id)
    expect((await api(ann.cookie, '/users')).status).toBe(401)
  })

  it('is not open to someone an administrator is signed in as', async () => {
    const { person, api, send } = await library({
      plugins: [admin({ allowImpersonatingAdmins: true })],
    })
    const ann = await person('Ann', { role: 'admin' })
    const bea = await person('Bea', { role: 'admin' })
    const res = await send('/api/auth/admin/impersonate-user', {
      method: 'POST',
      cookie: ann.cookie,
      headers: { origin: 'http://localhost' },
      body: JSON.stringify({ userId: bea.id }),
    })
    const cookie = res.headers
      .getSetCookie()
      .filter((c) => !c.includes('Max-Age=0'))
      .map((c) => c.split(';')[0])
      .join('; ')
    expect((await api(cookie, '/session')).body.state).toBe('impersonating')
    expect((await api(cookie, '/users')).status).toBe(403)
  })

  it('stays out of the API reference', async () => {
    const { send } = await library()
    const doc = (await (await send('/docs/json')).json()) as { paths: object }
    expect(Object.keys(doc.paths).filter((p) => p.startsWith(PATH))).toEqual([])
  })

  it('fails at start when nobody could open it, or anybody could', async () => {
    const start = async (options: Options, dashboard: true | UserDashboardOptions = true) => {
      const { auth, context } = await library({ plugins: [], ...options }, false)
      const { checkDashboard } = await import('../src/dashboard/routes')
      expect(context).toBeDefined()
      return checkDashboard(auth as never, dashboard === true ? {} : dashboard)
    }
    expect(start({})).rejects.toThrow('nobody could open it')
    const open = { user: { additionalFields: { role: { type: 'string', required: false } } } }
    expect(start(open)).rejects.toThrow("anyone could sign up with the role 'admin'")
    const closed = {
      user: { additionalFields: { role: { type: 'string', required: false, input: false } } },
    }
    expect(await start(closed)).toBeUndefined()
    expect(await start({}, { allow: () => true })).toBeUndefined()
  })
})

describe('who may do what', () => {
  it('allow decides who looks and who changes', async () => {
    const { person, api } = await library(
      {},
      {
        allow: ({ user, action }) => {
          if (user.email.startsWith('broken')) throw new Error('no')
          return user.email.startsWith('ann') || (user.email.startsWith('sam') && action === 'view')
        },
      },
    )
    const ann = await person('Ann', { role: 'admin' })
    const sam = await person('Sam', { role: 'admin' })
    const broken = await person('Broken', { role: 'admin' })
    expect((await api(sam.cookie, '/users')).status).toBe(200)
    expect((await api(sam.cookie, `/users/${ann.id}`, 'PATCH', { name: 'X' })).status).toBe(403)
    expect((await api(sam.cookie, `/users/${broken.id}`, 'DELETE')).status).toBe(403)
    expect((await api(sam.cookie, `/users/${broken.id}/actions/ban`, 'POST', {})).status).toBe(403)
    expect((await api(broken.cookie, '/users')).status).toBe(403)
    expect((await api(ann.cookie, `/users/${broken.id}`, 'DELETE')).status).toBe(200)
  })

  it("follows the admin plugin's own access control", async () => {
    const ac = createAccessControl(defaultStatements)
    const support = ac.newRole({ user: ['list', 'get', 'ban'], session: ['list'] })
    const { person, api } = await library({
      plugins: [
        admin({
          ac,
          roles: { admin: adminAc, support, user: ac.newRole({ user: [] }) },
          adminRoles: ['admin', 'support'],
        } as never),
      ],
    })
    const sam = await person('Sam', { role: 'support' })
    const raj = await person('Raj')
    const { can, roles } = (await api(sam.cookie, '/session')).body
    expect(can).toMatchObject({
      ban: true,
      sessions: true,
      delete: false,
      role: false,
      revoke: false,
    })
    expect(roles.known).toEqual(['admin', 'support', 'user'])
    expect((await api(sam.cookie, `/users/${raj.id}`, 'DELETE')).status).toBe(403)
    expect(
      (await api(sam.cookie, `/users/${sam.id}/actions/role`, 'POST', { roles: ['admin'] })).status,
    ).toBe(403)
    expect((await api(sam.cookie, `/users/${raj.id}/actions/ban`, 'POST', {})).status).toBe(200)
  })

  it('keeps an administrator from locking themselves out', async () => {
    const { person, api } = await library()
    const { id, cookie } = await person('Ann', { role: 'admin' })
    const role = await api(cookie, `/users/${id}/actions/role`, 'POST', { roles: ['user'] })
    expect(role).toMatchObject({ status: 400, body: { code: 'OWN_ACCOUNT' } })
    expect((await api(cookie, `/users/${id}`, 'DELETE')).status).toBe(400)
    expect((await api(cookie, `/users/${id}/actions/ban`, 'POST', {})).status).toBe(400)
  })
})

describe('the screens follow the configuration', () => {
  const fields = {
    membershipTier: { type: ['basic', 'patron'], required: false },
    finesOwed: { type: 'number', required: false },
    newsletter: { type: 'boolean', required: true, defaultValue: false },
    joinedAt: { type: 'date', required: false },
    taxId: { type: 'string', required: false, returned: false },
    legacyPassword: { type: 'string', required: false },
  }

  it('lists the fields with their types, and leaves out what must not be shown', async () => {
    const { person, api } = await library({ user: { additionalFields: fields } })
    const ann = await person('Ann', { role: 'admin', taxId: 'TAX-9', legacyPassword: 'OLD-9' })
    const { body } = await api(ann.cookie, '/session')
    const field = (name: string) => body.fields.find((f: { name: string }) => f.name === name)
    expect(field('membershipTier')).toEqual({
      name: 'membershipTier',
      label: 'Membership tier',
      type: 'choice',
      choices: ['basic', 'patron'],
      required: false,
      edit: 'update',
      filter: true,
    })
    expect(field('finesOwed')).toMatchObject({ type: 'number', edit: 'update', filter: false })
    expect(field('role').edit).toBeNull()
    expect(field('taxId')).toBeUndefined()
    expect(field('legacyPassword')).toBeUndefined()
    expect(body.has).toMatchObject({ admin: true, organizations: true, twoFactor: true })
    // no answer of any screen carries a secret
    const all = await Promise.all(
      ['/session', '/users', `/users/${ann.id}`, `/users/${ann.id}/export`].map((p) =>
        api(ann.cookie, p).then((r) => JSON.stringify(r.body)),
      ),
    )
    const token = decodeURIComponent(ann.cookie.split('=')[1] ?? '').split('.')[0] as string
    expect(token.length).toBeGreaterThan(20)
    for (const text of all)
      for (const secret of ['TAX-9', 'OLD-9', 'ACCESS-TOKEN', token])
        expect(text).not.toContain(secret)
  })

  it('searches, filters and sorts', async () => {
    const { person, api } = await library({ user: { additionalFields: fields } })
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj', { membershipTier: 'patron' })
    await person('Rajesh', { membershipTier: 'basic' })
    const names = async (query: string) =>
      (await api(ann.cookie, `/users?${query}`)).body.users.map((u: { name: string }) => u.name)
    expect(await names('search=RAJ&sort=name&direction=asc')).toEqual(['Raj', 'Rajesh'])
    expect(await names('search=raj&is.membershipTier=patron')).toEqual(['Raj'])
    expect(await names(`search=${raj.id}`)).toEqual(['Raj'])
    expect(await names('is.role=admin')).toEqual(['Ann'])
    expect((await api(ann.cookie, '/users?is.finesOwed=1')).status).toBe(400)
    expect((await api(ann.cookie, '/users?is.taxId=TAX-9')).status).toBe(400)
    expect((await api(ann.cookie, '/users?sort=taxId')).status).toBe(400)
  })

  it('saves fields as their own types and refuses what does not fit', async () => {
    const { person, api, context } = await library({ user: { additionalFields: fields } })
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj')
    const save = (data: unknown) => api(ann.cookie, `/users/${raj.id}`, 'PATCH', data)
    expect(
      (await save({ membershipTier: 'patron', finesOwed: 3.5, joinedAt: '2026-01-02T00:00:00Z' }))
        .status,
    ).toBe(200)
    const saved = await context.internalAdapter.findUserById(raj.id)
    expect(saved).toMatchObject({ membershipTier: 'patron', finesOwed: 3.5 })
    expect(new Date(saved.joinedAt).getUTCFullYear()).toBe(2026)
    for (const wrong of [
      { membershipTier: 'gold' },
      { finesOwed: 'lots' },
      { newsletter: 'yes' },
      { name: '' },
      { taxId: 'x' },
      { role: 'admin' },
      { banned: true },
      { id: 'x' },
      { nothing: 1 },
      { email: 'not an address' },
    ])
      expect([wrong, (await save(wrong)).status]).toEqual([wrong, 400])
    expect((await save({ email: 'ANN@example.com' })).body.code).toBe('EMAIL_TAKEN')
    expect((await save({ email: 'Raj.Patel@Example.com' })).status).toBe(200)
    expect((await context.internalAdapter.findUserById(raj.id)).email).toBe('raj.patel@example.com')
  })

  it("shows other plugins' data about a user, and the app's own", async () => {
    const { person, api, context } = await library(
      {},
      { userData: { Loans: (user) => [{ book: 'Middlemarch', member: user.id }] } },
    )
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj')
    const branch = await context.adapter.create({
      model: 'organization',
      data: { name: 'North Branch', slug: 'north', createdAt: new Date() },
    })
    await context.adapter.create({
      model: 'member',
      data: { organizationId: branch.id, userId: raj.id, role: 'owner', createdAt: new Date() },
    })
    const detail = (await api(ann.cookie, `/users/${raj.id}`)).body
    expect(detail.sections.map((s: Json) => [s.label, s.count])).toEqual([
      ['Organizations', 1],
      ['Invitations sent', 0],
    ])
    expect(detail.sessions).toHaveLength(1)
    const member = (await api(ann.cookie, `/users/${raj.id}/data/member`)).body
    expect(member.names.organizationId[branch.id]).toBe('North Branch')
    expect((await api(ann.cookie, `/users/${raj.id}/data/session`)).status).toBe(404)
    expect((await api(ann.cookie, `/users/${raj.id}/app/Loans`)).body.rows).toEqual([
      { book: 'Middlemarch', member: raj.id },
    ])
    const document = (await api(ann.cookie, `/users/${raj.id}/export`)).body
    expect(document.data.Loans).toHaveLength(1)
    expect(document.data.Organizations).toHaveLength(1)
    const org = (await api(ann.cookie, `/organizations/${branch.id}`)).body
    expect(org.members[0]).toMatchObject({ name: 'Raj', role: 'owner' })
    expect((await api(ann.cookie, '/organizations?search=NORTH')).body.total).toBe(1)
  })
})

describe('actions', () => {
  it('bans, signs out, sets a password, resets two-factor and deletes', async () => {
    const { person, api, context, send } = await library()
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj')
    await context.internalAdapter.updateUser(raj.id, { twoFactorEnabled: true })
    const act = (action: string, body: unknown = {}) =>
      api(ann.cookie, `/users/${raj.id}/actions/${action}`, 'POST', body).then((r) => r.status)
    const user = () => context.internalAdapter.findUserById(raj.id)
    const signedIn = async () => (await send('/loans', { cookie: raj.cookie })).status === 200

    expect(await signedIn()).toBe(true)
    const [session] = (await api(ann.cookie, `/users/${raj.id}`)).body.sessions
    // a session of someone else is not found under this user
    expect(
      (await api(ann.cookie, `/users/${ann.id}/sessions/${session.id}`, 'DELETE')).status,
    ).toBe(404)
    expect(
      (await api(ann.cookie, `/users/${raj.id}/sessions/${session.id}`, 'DELETE')).status,
    ).toBe(200)
    expect(await signedIn()).toBe(false)

    expect(await act('ban', { reason: 'Unreturned books', seconds: 3600 })).toBe(200)
    expect(await user()).toMatchObject({ banned: true, banReason: 'Unreturned books' })
    expect(await act('unban')).toBe(200)
    expect((await user()).banned).toBe(false)

    expect(await act('password', { password: 'short' })).toBe(400)
    expect(await act('password', { password: 'a-new-password' })).toBe(200)
    const again = await send('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email: raj.email, password: 'a-new-password' }),
    })
    expect(again.status).toBe(200)

    expect(await act('reset-two-factor')).toBe(200)
    expect((await user()).twoFactorEnabled).toBe(false)
    expect(await act('role', { roles: ['admin'] })).toBe(200)
    expect((await user()).role).toBe('admin')
    expect(await act('role', { roles: ['owner'] })).toBe(400)
    expect(await act('nonsense')).toBe(404)

    expect((await api(ann.cookie, `/users/${raj.id}`, 'DELETE')).status).toBe(200)
    expect((await api(ann.cookie, `/users/${raj.id}`)).status).toBe(404)
  })

  it('adds a user who can sign in', async () => {
    const { person, api, send } = await library()
    const ann = await person('Ann', { role: 'admin' })
    const made = await api(ann.cookie, '/users', 'POST', {
      email: 'mei@example.com',
      name: 'Mei',
      password: PASSWORD,
    })
    expect(made.status).toBe(201)
    const signIn = await send('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email: 'mei@example.com', password: PASSWORD }),
    })
    expect(signIn.status).toBe(200)
    const twice = await api(ann.cookie, '/users', 'POST', { email: 'mei@example.com', name: 'Mei' })
    expect(twice.status).toBe(400)
  })

  it('works without the admin plugin, on a role field of the app', async () => {
    const role = { type: 'string', required: false, input: false, defaultValue: 'member' }
    const { person, api, context } = await library({
      plugins: [],
      user: { additionalFields: { role } },
    })
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj')
    const { can, has } = (await api(ann.cookie, '/session')).body
    expect(can).toMatchObject({ update: true, delete: true, role: true, ban: false, create: false })
    expect(has).toMatchObject({ admin: false, organizations: false })
    expect((await api(ann.cookie, `/users/${raj.id}`, 'PATCH', { name: 'Raj P' })).status).toBe(200)
    expect(
      (await api(ann.cookie, `/users/${raj.id}/actions/role`, 'POST', { roles: ['admin'] })).status,
    ).toBe(200)
    expect(await context.internalAdapter.findUserById(raj.id)).toMatchObject({
      name: 'Raj P',
      role: 'admin',
    })
    expect((await api(ann.cookie, `/users/${raj.id}/actions/ban`, 'POST', {})).status).toBe(403)
    expect((await api(ann.cookie, `/users/${raj.id}`, 'DELETE')).status).toBe(200)
    expect(await context.internalAdapter.findUserById(raj.id)).toBeNull()
    expect((await api(ann.cookie, '/organizations')).status).toBe(404)
  })

  it('tells the sign-in page which methods and codes the config has', async () => {
    const { api } = await library({
      emailAndPassword: { enabled: true, minPasswordLength: 12, sendResetPassword: async () => {} },
      plugins: [
        admin(),
        twoFactor({ trustDeviceMaxAge: 7 * 86_400, totpOptions: { digits: 8 } }),
        emailOTP({ otpLength: 5, sendVerificationOTP: async () => {} }),
      ],
    })
    const { body } = await api('', '/session')
    expect(body.signIn).toMatchObject({
      password: true,
      emailOtp: true,
      magicLink: false,
      passkey: false,
      passwordReset: true,
      verificationMail: false,
      minPasswordLength: 12,
      digits: { mail: 5, app: 8, secondMail: 6 },
      trustDays: 7,
    })
    // the rest of the settings is for people who are in
    expect(body.rules).toBeUndefined()
  })

  it('shows the account settings of the config, with the defaults of Better Auth', async () => {
    const usual = await library()
    const ann = await usual.person('Ann', { role: 'admin' })
    expect((await usual.api(ann.cookie, '/session')).body.rules).toEqual({
      signUp: true,
      verifiedOnly: false,
      sessionSeconds: 7 * 86_400,
    })
    const strict = await library({
      emailAndPassword: { enabled: true, disableSignUp: true, requireEmailVerification: true },
      session: { expiresIn: 3600 },
    })
    const eva = await strict.person('Eva', { role: 'admin' })
    expect((await strict.api(eva.cookie, '/session')).body.rules).toEqual({
      signUp: false,
      verifiedOnly: true,
      sessionSeconds: 3600,
    })
  })

  it('mails a password link that ends on the page for a new password', async () => {
    const mails: { url: string }[] = []
    const { api, person, send } = await library({
      emailAndPassword: {
        enabled: true,
        sendResetPassword: async (mail: { url: string }) => void mails.push(mail),
      },
    })
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj')
    expect((await api(ann.cookie, `/users/${raj.id}/actions/reset-mail`, 'POST', {})).status).toBe(
      200,
    )
    // the same mail, asked for on the sign-in page
    await send('/api/auth/request-password-reset', {
      method: 'POST',
      headers: { origin: 'http://localhost' },
      body: JSON.stringify({ email: raj.email, redirectTo: `${PATH}?reset` }),
    })
    expect(mails).toHaveLength(2)
    for (const { url } of mails) {
      const link = new URL(url)
      const opened = await send(link.pathname + link.search)
      expect(opened.status).toBe(302)
      const page = new URL(opened.headers.get('location') as string, 'http://localhost')
      expect(page.pathname).toBe(PATH)
      expect(page.searchParams.has('reset')).toBe(true)
      expect((await send(page.pathname + page.search)).status).toBe(200)
      const changed = await send('/api/auth/reset-password', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
        body: JSON.stringify({ newPassword: 'another1234', token: page.searchParams.get('token') }),
      })
      expect(changed.status).toBe(200)
    }
  })

  it('counts sign-ups by day for the overview', async () => {
    const { person, api } = await library()
    const ann = await person('Ann', { role: 'admin' })
    await person('Raj')
    const { body } = await api(ann.cookie, '/overview?offset=0')
    expect(body).toMatchObject({ total: 2, newUsers: 2, newUsersBefore: 0, banned: 0 })
    expect(body.signUps).toHaveLength(30)
    expect(body.signUps.at(-1)).toEqual({ day: new Date().toISOString().slice(0, 10), count: 2 })
    expect(body.methods).toEqual([{ id: 'credential', name: 'Password', count: 2 }])
  })

  it('logs who changed whom, without personal data', async () => {
    const lines: LogRecord[] = []
    const capture = definePlugin({
      name: 'capture',
      setup: ({ onLog }) => onLog((r) => lines.push(r)),
    })
    const { app, person, api, send } = await library()
    app.use(capture())
    setLogLevel(app, 'info')
    const ann = await person('Ann', { role: 'admin' })
    const raj = await person('Raj')
    await api(ann.cookie, `/users/${raj.id}/actions/ban`, 'POST', {})
    const line = lines.find((l) => l.msg === 'user dashboard action')
    expect(line).toMatchObject({ action: 'ban', userId: raj.id, adminId: ann.id })
    expect(JSON.stringify(line)).not.toContain('example.com')
    await send(`${PATH}/api/users.csv`, { cookie: ann.cookie })
    expect(lines).toContainEqual(
      expect.objectContaining({ action: 'export list', adminId: ann.id }),
    )
  })
})

describe('the page', () => {
  it('runs only its own files, from its own origin', async () => {
    const { send } = await library({}, { prefix: '/staff/people', title: '<b>Staff</b>' })
    const res = await send('/staff/people')
    const html = await res.text()
    const policy = res.headers.get('content-security-policy') ?? ''
    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(html).not.toContain('<b>Staff')
    expect(html).not.toMatch(/(src|href)="https?:/)
    const files = [...html.matchAll(/\/staff\/people\/assets\/[^"]+/g)].map((m) => m[0])
    // the script, the styles and the font
    expect(files).toHaveLength(3)
    for (const file of files) {
      const asset = await send(file)
      expect(asset.status).toBe(200)
      expect((await asset.text()).length).toBeGreaterThan(500)
    }
    expect((await send('/staff/people/assets/constructor')).status).toBe(404)
  })

  it('brings the font its styles ask for', async () => {
    const { send } = await library()
    const css = await (await send(`${PATH}/assets/style.css`)).text()
    const fonts = [...css.matchAll(/url\("?([^")]+\.woff2[^")]*)/g)].map((m) => m[1])
    expect(fonts).toHaveLength(2)
    for (const file of fonts) {
      const font = await send(`${PATH}/assets/${file}`)
      expect(font.headers.get('content-type')).toBe('font/woff2')
      expect((await font.text()).slice(0, 4)).toBe('wOF2')
    }
    const page = await send(PATH)
    expect(page.headers.get('content-security-policy')).toContain("font-src 'self'")
    // the one that is loaded early is one of them
    const early = /as="font"[^>]*assets\/([^"]+)"/.exec(await page.text())?.[1]
    expect(fonts).toContain(early)
  })

  it('is compressed for a browser that takes it', async () => {
    const { send } = await library()
    const plain = await send(`${PATH}/assets/app.js`)
    const zipped = await send(`${PATH}/assets/app.js`, { headers: { 'accept-encoding': 'gzip' } })
    expect(plain.headers.get('content-encoding')).toBeNull()
    expect(zipped.headers.get('content-encoding')).toBe('gzip')
    expect(new TextDecoder().decode(Bun.gunzipSync(await zipped.arrayBuffer()))).toBe(
      await plain.text(),
    )
  })

  it('is built from the source in tools/user-dashboard', () => {
    const build = join(import.meta.dir, '../../../tools/user-dashboard/build.ts')
    const { exitCode, stderr } = Bun.spawnSync(['bun', build, '--check'], { stderr: 'pipe' })
    expect(stderr.toString()).toBe('')
    expect(exitCode).toBe(0)
  })
})

describe('the list', () => {
  const rows = (csv: string) => csv.trim().split('\r\n')

  it('comes in pages of the size that was asked for, up to 100', async () => {
    const { person, api } = await library()
    const boss = await person('Boss', { role: 'admin' })
    await person('Ada')
    await person('Grace')
    const page = await api(boss.cookie, '/users?pageSize=2')
    expect(page.body).toMatchObject({ total: 3, pageSize: 2 })
    expect(page.body.users).toHaveLength(2)
    expect((await api(boss.cookie, '/users?pageSize=5000')).body.pageSize).toBeLessThanOrEqual(100)
    expect((await api(boss.cookie, '/users?pageSize=nonsense')).body.pageSize).toBe(25)
  })

  it('exports the users that match, without hidden fields', async () => {
    const { send, person } = await library({
      user: {
        additionalFields: {
          nickname: { type: 'string', required: false },
          internalNote: { type: 'string', required: false, returned: false },
        },
      },
    })
    const boss = await person('Boss', { role: 'admin' })
    await person('Ada', { nickname: '=HYPERLINK("x")', internalNote: 'owes money' })
    await person('Grace', { nickname: 'Amazing, really' })
    const all = await send(`${PATH}/api/users.csv`, { cookie: boss.cookie })
    expect(all.headers.get('content-type')).toContain('text/csv')
    expect(all.headers.get('cache-control')).toBe('no-store')
    const csv = await all.text()
    expect(rows(csv)).toHaveLength(4)
    // a spreadsheet must not run what a user typed
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain('"Amazing, really"')
    expect(csv).not.toContain('internalNote')
    expect(csv).not.toContain('owes money')
    const some = await send(`${PATH}/api/users.csv?is.role=admin`, { cookie: boss.cookie })
    expect(rows(await some.text())).toHaveLength(2)
  })

  it('exports nothing for someone who may not see users', async () => {
    const { send, person } = await library()
    const member = await person('Ada')
    expect((await send(`${PATH}/api/users.csv`)).status).toBe(401)
    expect((await send(`${PATH}/api/users.csv`, { cookie: member.cookie })).status).toBe(403)
  })

  it('offers the roles of the configuration, and a new user their default one', async () => {
    const plain = await library()
    const boss = await plain.person('Boss', { role: 'admin' })
    expect((await plain.api(boss.cookie, '/session')).body.roles.suggested).toEqual([
      'admin',
      'user',
    ])
    const ac = createAccessControl(defaultStatements)
    const own = await library({
      plugins: [
        admin({ ac, roles: { admin: adminAc, librarian: ac.newRole({ user: ['list'] }) } }),
      ],
    })
    const head = await own.person('Head', { role: 'admin' })
    expect((await own.api(head.cookie, '/session')).body.roles.suggested).toEqual([
      'admin',
      'librarian',
    ])
  })
})

describe('tmn better-auth admin', () => {
  const run = async (auth: unknown, args: string[], flags: Record<string, unknown> = {}) => {
    const printed: string[] = []
    const result = await adminCommand(auth as never).run({
      args,
      flags,
      print: (text: string) => printed.push(text),
    } as never)
    return { result: result as Json, printed: printed.join('\n') }
  }

  it('promotes a user, and makes the first account with --create', async () => {
    const { auth, person, api, send } = await library()
    const raj = await person('Raj')
    await run(auth, ['RAJ@example.com'])
    expect((await api(raj.cookie, '/users')).status).toBe(200)

    expect(run(auth, ['ann@example.com'])).rejects.toThrow('--create')
    const { result, printed } = await run(auth, ['ann@example.com'], { create: true })
    expect(printed).toContain(result.password)
    const signIn = await send('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email: 'ann@example.com', password: result.password }),
    })
    const cookie = signIn.headers.getSetCookie()[0]?.split(';')[0] as string
    expect((await api(cookie, '/session')).body.state).toBe('in')
  })

  it('says what is missing when users have no role', async () => {
    const { auth } = await library({ plugins: [] }, false)
    expect(run(auth, ['ann@example.com'])).rejects.toThrow('no role')
  })
})
