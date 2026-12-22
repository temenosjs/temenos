// The user dashboard in the app's audit log (ADR-167), with Better Auth and the app on one database.
import { Database as BunSqlite } from 'bun:sqlite'
import { afterAll, describe, expect, it } from 'bun:test'
import { auditTable, drizzle } from '@temenosjs/drizzle'
import * as sqlite from '@temenosjs/drizzle/sqlite'
import { betterAuth as createAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin } from 'better-auth/plugins'
import { sql } from 'drizzle-orm'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import * as pg from 'drizzle-orm/pg-core'
import { drizzle as postgresClient } from 'drizzle-orm/postgres-js'
import * as lite from 'drizzle-orm/sqlite-core'
import postgres from 'postgres'
import { type AuditEntry, audit, createApp, database, runWithContext } from 'temenos'
import { betterAuth } from '../src'

const PASSWORD = 'password1234'
const URL_ =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = postgres(URL_, { max: 4, onnotice: () => {}, connect_timeout: 3 })
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable)
  console.warn('Dashboard audit tests skipped on Postgres: docker compose up -d postgres')
const TABLES = 'bad_user, bad_session, bad_account, bad_verification, bad_audit'
afterAll(async () => {
  if (reachable) await client.unsafe(`drop table if exists ${TABLES}`)
  await client.end()
})

/** Better Auth's tables in either dialect. */
function tablesFor(kind: 'pg' | 'sqlite') {
  const text = (name: string) => (kind === 'pg' ? pg.text(name) : (lite.text(name) as never))
  const flag = (name: string) =>
    kind === 'pg' ? pg.boolean(name) : (lite.integer(name, { mode: 'boolean' }) as never)
  const at = (name: string) =>
    kind === 'pg'
      ? pg.timestamp(name, { withTimezone: true })
      : (lite.integer(name, { mode: 'timestamp_ms' }) as never)
  const table = (kind === 'pg' ? pg.pgTable : lite.sqliteTable) as typeof pg.pgTable
  const id = () => text('id').primaryKey()
  const when = () => ({ createdAt: at('created_at'), updatedAt: at('updated_at') })
  return {
    user: table('bad_user', {
      id: id(),
      name: text('name'),
      email: text('email'),
      emailVerified: flag('email_verified'),
      image: text('image'),
      cardNumber: text('card_number'),
      role: text('role'),
      banned: flag('banned'),
      banReason: text('ban_reason'),
      banExpires: at('ban_expires'),
      ...when(),
    }),
    session: table('bad_session', {
      id: id(),
      token: text('token'),
      userId: text('user_id'),
      expiresAt: at('expires_at'),
      ipAddress: text('ip_address'),
      userAgent: text('user_agent'),
      impersonatedBy: text('impersonated_by'),
      ...when(),
    }),
    account: table('bad_account', {
      id: id(),
      accountId: text('account_id'),
      providerId: text('provider_id'),
      userId: text('user_id'),
      accessToken: text('access_token'),
      refreshToken: text('refresh_token'),
      idToken: text('id_token'),
      accessTokenExpiresAt: at('access_token_expires_at'),
      refreshTokenExpiresAt: at('refresh_token_expires_at'),
      scope: text('scope'),
      password: text('password'),
      ...when(),
    }),
    verification: table('bad_verification', {
      id: id(),
      identifier: text('identifier'),
      value: text('value'),
      expiresAt: at('expires_at'),
      ...when(),
    }),
  }
}

function ddl(kind: 'pg' | 'sqlite'): string[] {
  const at = kind === 'pg' ? 'timestamptz' : 'integer'
  const flag = kind === 'pg' ? 'boolean' : 'integer'
  const json = kind === 'pg' ? 'jsonb' : 'text'
  const when = `created_at ${at}, updated_at ${at}`
  return [
    `create table bad_user (id text primary key, name text, email text unique, email_verified ${flag},
      image text, card_number text, role text, banned ${flag}, ban_reason text, ban_expires ${at}, ${when})`,
    `create table bad_session (id text primary key, token text, user_id text, expires_at ${at},
      ip_address text, user_agent text, impersonated_by text, ${when})`,
    `create table bad_account (id text primary key, account_id text, provider_id text, user_id text,
      access_token text, refresh_token text, id_token text, access_token_expires_at ${at},
      refresh_token_expires_at ${at}, scope text, password text, ${when})`,
    `create table bad_verification (id text primary key, identifier text, value text,
      expires_at ${at}, ${when})`,
    `create table bad_audit (id text primary key, action text not null, actor_id text, api_key_id text,
      target_type text, target_id text, changes ${json}, meta ${json}, request_id text, ip text,
      tenant_id text, created_at ${at} not null)`,
  ]
}

async function library(kind: 'pg' | 'sqlite', withLog = true) {
  let db: object
  let plugin: ReturnType<typeof drizzle>
  if (kind === 'pg') {
    await client.unsafe(`drop table if exists ${TABLES}`)
    for (const statement of ddl(kind)) await client.unsafe(statement)
    const wrapped = database(postgresClient({ client }))
    db = wrapped
    plugin = drizzle(wrapped, withLog ? { audit: auditTable('bad_audit') } : {})
  } else {
    const raw = sqliteClient(new BunSqlite(':memory:'))
    for (const statement of ddl(kind)) raw.run(sql.raw(statement))
    const wrapped = database(raw)
    db = wrapped
    plugin = sqlite.drizzle(
      wrapped,
      withLog ? { audit: sqlite.auditTable('bad_audit') } : {},
    ) as never
  }
  const mails: string[] = []
  const auth = createAuth({
    database: drizzleAdapter(db, { provider: kind, schema: tablesFor(kind) }),
    emailAndPassword: {
      enabled: true,
      sendResetPassword: async ({ user }: { user: { email: string } }) =>
        void mails.push(user.email),
    },
    user: { additionalFields: { cardNumber: { type: 'string', required: false } } },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL: 'http://localhost',
    plugins: [admin({ defaultRole: 'member' })],
  } as never)
  const app = createApp({ logger: { level: 'silent' } })
    .use(plugin)
    .use(betterAuth(auth as never, { dashboard: true, rateLimit: false }))
  // biome-ignore lint/suspicious/noExplicitAny: Better Auth's context, used as the dashboard does
  const context = (await auth.$context) as any
  const send = (cookie: string, path: string, method = 'GET', body?: unknown) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          cookie,
          origin: 'http://localhost',
          'x-dashboard': '1',
          'sec-fetch-site': 'same-origin',
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    )
  const person = async (name: string, role: string) => {
    const email = `${name.toLowerCase()}@example.com`
    const user = await context.internalAdapter.createUser({ name, email, emailVerified: true })
    await context.internalAdapter.updateUser(user.id, { role })
    await context.internalAdapter.linkAccount({
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: await context.password.hash(PASSWORD),
    })
    const res = await send('', '/api/auth/sign-in/email', 'POST', { email, password: PASSWORD })
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0])
    return { id: String(user.id), cookie: cookie.join('; ') }
  }
  const api = async (cookie: string, path: string, method = 'GET', body?: unknown) =>
    (await send(cookie, `/admin/users/api${path}`, method, body)).status
  /** The entries since the last call, oldest first. */
  let seen = 0
  const news = async (): Promise<AuditEntry[]> => {
    const { data } = await runWithContext(app, () => audit.list({ limit: 200 }))
    const all = data.toReversed().slice(seen)
    seen = data.length
    return all
  }
  return { app, context, person, api, send, news, mails, db }
}

const HIDDEN = '[REDACTED]'

for (const kind of ['pg', 'sqlite'] as const) {
  describe.skipIf(kind === 'pg' && !reachable)(`the dashboard in the audit log: ${kind}`, () => {
    it('records who changed what on whom, and no personal data', async () => {
      const { person, api, news, mails } = await library(kind)
      const ann = await person('Ann', 'admin')
      const raj = await person('Raj', 'member')
      const user = `/users/${raj.id}`

      expect(await api(ann.cookie, user, 'PATCH', { name: 'Rajan', emailVerified: false })).toBe(
        200,
      )
      const [updated] = await news()
      expect(updated).toMatchObject({
        action: 'user.updated',
        actorId: ann.id,
        target: { type: 'user', id: raj.id },
        changes: {
          name: { from: HIDDEN, to: HIDDEN },
          emailVerified: { from: true, to: false },
        },
      })
      expect(Object.keys(updated?.changes ?? {}).sort()).toEqual(['emailVerified', 'name'])
      expect(updated?.requestId).toBeString()

      // the same values again: nothing changed, so nothing to record
      expect(await api(ann.cookie, user, 'PATCH', { name: 'Rajan' })).toBe(200)
      expect(await news()).toEqual([])

      const action = (name: string, body: object = {}) =>
        api(ann.cookie, `${user}/actions/${name}`, 'POST', body)
      expect(await action('role', { roles: ['admin'] })).toBe(200)
      expect(await action('ban', { reason: 'Keeps books' })).toBe(200)
      expect(await action('unban')).toBe(200)
      expect(await action('password', { password: 'another-password' })).toBe(200)
      expect(await action('sign-out')).toBe(200)
      expect(await action('reset-mail')).toBe(200)
      expect(mails).toEqual(['raj@example.com'])
      const entries = await news()
      expect(entries.map((e) => e.action)).toEqual([
        'user.role_changed',
        'user.banned',
        'user.unbanned',
        'user.password_set',
        'user.signed_out',
        'user.reset_mail_sent',
      ])
      expect(entries[0]?.changes).toEqual({ role: { from: 'member', to: 'admin' } })
      expect(entries[1]?.changes).toMatchObject({
        banned: { to: true },
        banReason: { from: null, to: 'Keeps books' },
      })
      expect(entries[3]?.changes).toBeNull()

      expect(await api(ann.cookie, `${user}/export`)).toBe(200)
      expect(await api(ann.cookie, '/users.csv')).toBe(200)
      expect(await api(ann.cookie, user, 'DELETE')).toBe(200)
      const last = await news()
      expect(last.map((e) => [e.action, e.target?.id ?? null])).toEqual([
        ['user.exported', raj.id],
        ['user.list_exported', null],
        ['user.deleted', raj.id],
      ])
      expect(last[2]?.changes).toMatchObject({ email: { from: HIDDEN }, role: { from: 'admin' } })

      const everything = JSON.stringify([updated, ...entries, ...last])
      for (const personal of ['Raj', 'example.com', 'another-password'])
        expect(everything).not.toContain(personal)
    })

    it('records a new user, a session ended and a sign-in method removed', async () => {
      const { person, api, news, context } = await library(kind)
      const ann = await person('Ann', 'admin')
      const body = { email: 'bea@example.com', name: 'Bea', role: ['member'] }
      expect(await api(ann.cookie, '/users', 'POST', body)).toBe(201)
      const [created] = await news()
      expect(created).toMatchObject({
        action: 'user.created',
        actorId: ann.id,
        changes: { email: { to: HIDDEN }, role: { to: 'member' } },
      })
      const raj = await person('Raj', 'member')
      const [session] = await context.internalAdapter.listSessions(raj.id)
      const [account] = await context.internalAdapter.findAccounts(raj.id)
      const user = `/users/${raj.id}`
      expect(await api(ann.cookie, `${user}/sessions/${session.id}`, 'DELETE')).toBe(200)
      expect(await api(ann.cookie, `${user}/accounts/${account.id}`, 'DELETE')).toBe(200)
      expect((await news()).map((e) => [e.action, e.meta])).toEqual([
        ['user.session_revoked', null],
        ['user.account_unlinked', { provider: 'credential' }],
      ])
    })

    it('records signing in as a user, under the administrator', async () => {
      const { person, send, news } = await library(kind)
      const ann = await person('Ann', 'admin')
      const raj = await person('Raj', 'member')
      const signInAs = (cookie: string, userId: string) =>
        send(cookie, '/api/auth/admin/impersonate-user', 'POST', { userId })
      const res = await signInAs(ann.cookie, raj.id)
      expect(res.status).toBe(200)
      expect(res.headers.getSetCookie().join()).toContain('session_token')
      expect(((await res.json()) as { user: { id: string } }).user.id).toBe(raj.id)
      expect(await news()).toEqual([
        expect.objectContaining({
          action: 'user.signed_in_as',
          actorId: ann.id,
          target: { type: 'user', id: raj.id },
        }),
      ])
      // refused: nothing happened
      expect((await signInAs(raj.cookie, ann.id)).status).toBe(403)
      expect(await news()).toEqual([])
    })

    it('a refused change leaves no entry, and a change without an entry does not stay', async () => {
      const { person, api, news, context, db } = await library(kind)
      const ann = await person('Ann', 'admin')
      const raj = await person('Raj', 'member')
      expect(await api(ann.cookie, `/users/${ann.id}`, 'DELETE')).toBe(400)
      expect(await api(raj.cookie, `/users/${ann.id}`, 'DELETE')).toBe(403)
      expect(await api(ann.cookie, '/users/nobody/actions/ban', 'POST', {})).toBe(404)
      expect(await news()).toEqual([])

      const drop = sql.raw('drop table bad_audit')
      if (kind === 'pg') await (db as ReturnType<typeof postgresClient>).execute(drop)
      else (db as ReturnType<typeof sqliteClient>).run(drop)
      expect(await api(ann.cookie, `/users/${raj.id}/actions/ban`, 'POST', {})).toBe(500)
      expect((await context.internalAdapter.findUserById(raj.id)).banned).toBeFalsy()
      expect(await api(ann.cookie, `/users/${raj.id}`, 'DELETE')).toBe(500)
      expect(await context.internalAdapter.findUserById(raj.id)).not.toBeNull()
    })

    it('works as before in an app without an audit log', async () => {
      const { person, api, context } = await library(kind, false)
      const ann = await person('Ann', 'admin')
      const raj = await person('Raj', 'member')
      expect(await api(ann.cookie, `/users/${raj.id}/actions/ban`, 'POST', {})).toBe(200)
      expect((await context.internalAdapter.findUserById(raj.id)).banned).toBe(true)
    })
  })
}
