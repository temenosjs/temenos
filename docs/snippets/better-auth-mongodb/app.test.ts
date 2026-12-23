import { afterAll, describe, expect, it } from 'bun:test'
import { betterAuth } from '@temenosjs/better-auth'
import { mongodb } from '@temenosjs/mongodb'
import { ObjectId } from 'mongodb'
import { audit, createApp, runWithContext, transaction } from 'temenos'
import { client, db, reachable } from './src/database/db'

const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'password1234'

if (!reachable) console.warn('Better Auth tests skipped: run `docker compose up -d mongo`')
afterAll(async () => {
  if (reachable) await client.close()
})

describe.skipIf(!reachable)('Better Auth on MongoDB', async () => {
  if (!reachable) return
  const { auth } = await import('./src/auth/auth')
  const { app } = await import('./src/app')

  const send = (
    path: string,
    cookie = '',
    method = 'GET',
    body?: unknown,
    to: Pick<typeof app, 'handle'> = app,
  ) =>
    to.handle(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: { cookie, origin: ORIGIN, 'x-dashboard': '1', 'content-type': 'application/json' },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    )
  const signUp = async (name: string) => {
    const email = `${name.toLowerCase()}@example.com`
    const res = await send('/api/auth/sign-up/email', '', 'POST', {
      name,
      email,
      password: PASSWORD,
    })
    expect(res.status).toBe(200)
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0])
    const { user } = (await res.json()) as { user: { id: string } }
    return { id: user.id, cookie: cookie.join('; ') }
  }

  it('signs up and in, and the session is the user of the app', async () => {
    expect((await send('/me')).status).toBe(401)
    const ann = await signUp('Ann')
    const me = await send('/me', ann.cookie)
    expect(await me.json()).toEqual({ id: ann.id, role: 'member' })
    const signIn = (password: string) =>
      send('/api/auth/sign-in/email', '', 'POST', { email: 'ann@example.com', password })
    expect((await signIn(PASSWORD)).status).toBe(200)
    expect((await signIn('not-the-password')).status).toBe(401)
  })

  it('makes the collections and a unique index on the email', async () => {
    const indexes = async () => (await db.collection('user').indexes()).filter((i) => i.unique)
    // made in the background when Better Auth starts
    for (let i = 0; i < 50 && (await indexes()).length === 0; i++) await Bun.sleep(50)
    expect((await indexes()).map((i) => i.key)).toEqual([{ email: 1 }])
  })

  it('keeps ids as ObjectId, and hands them out as text', async () => {
    const { id } = await signUp('Dev')
    expect(await db.collection('user').findOne({ _id: new ObjectId(id) })).toMatchObject({
      email: 'dev@example.com',
    })
  })

  it('joins transaction(): a sign-up inside one is undone with it', async () => {
    const before = await db.collection('user').countDocuments()
    const signUpThenFail = () =>
      transaction(async () => {
        await auth.api.signUpEmail({
          body: { name: 'Ben', email: 'ben@example.com', password: PASSWORD },
        })
        throw new Error('the card printer is offline')
      })
    await expect(runWithContext(app, signUpThenFail)).rejects.toThrow('card printer')
    expect(await db.collection('user').countDocuments()).toBe(before)
  })

  it('serves the user dashboard, and its changes are in the audit log', async () => {
    const [lib, cy] = [await signUp('Lib'), await signUp('Cy')]
    const context = await auth.$context
    await context.internalAdapter.updateUser(lib.id, { role: 'admin' })
    const audited = createApp()
      .use(mongodb(db, { audit: 'audit_log' }))
      .use(betterAuth(auth, { dashboard: true }))
    const api = (path: string, method?: string, body?: unknown) =>
      send(`/admin/users/api/users${path}`, lib.cookie, method, body, audited)

    for (const search of ['cy@example', cy.id]) {
      const found = (await (await api(`?search=${search}`)).json()) as { users: { id: string }[] }
      expect(found.users.map((u) => u.id)).toEqual([cy.id])
    }
    expect((await api(`/${cy.id}/actions/role`, 'POST', { roles: ['admin'] })).status).toBe(200)
    expect((await api(`/${cy.id}`, 'DELETE')).status).toBe(200)
    const { data } = await runWithContext(audited, () =>
      audit.list({ target: { type: 'user', id: cy.id } }),
    )
    expect(data.map((e) => [e.action, e.actorId, e.changes?.role])).toEqual([
      ['user.deleted', lib.id, { from: 'admin' }],
      ['user.role_changed', lib.id, { from: 'member', to: 'admin' }],
    ])
  })
})
