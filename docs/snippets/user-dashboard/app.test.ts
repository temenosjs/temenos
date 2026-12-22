import { beforeAll, expect, it } from 'bun:test'
import { app, auth, customised } from './app'

beforeAll(async () => {
  await (await auth.$context).runMigrations()
})

const open = (target: typeof app | typeof customised, path: string, cookie = '') =>
  target.handle(
    new Request(`http://localhost:3000${path}`, { headers: { 'x-dashboard': '1', cookie } }),
  )

async function signUp(email: string, role: string) {
  const context = await auth.$context
  const answer = await auth.api.signUpEmail({
    body: { email, name: 'Ann', password: 'password1234' },
    asResponse: true,
  })
  const found = await context.internalAdapter.findUserByEmail(email)
  await context.internalAdapter.updateUser(found?.user.id ?? '', { role })
  const cookie = answer.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ')
  return { id: found?.user.id ?? '', cookie }
}

it('the page is served, and its data is for admins only', async () => {
  expect((await open(app, '/admin/users')).status).toBe(200)
  expect((await open(app, '/admin/users/api/users')).status).toBe(401)
  const member = await signUp('member@example.com', 'member')
  expect((await open(app, '/admin/users/api/users', member.cookie)).status).toBe(403)
  const boss = await signUp('admin@example.com', 'admin')
  expect((await open(app, '/admin/users/api/users', boss.cookie)).status).toBe(200)
})

it('the options move it, let support look and add the loans tab', async () => {
  const support = await signUp('support@example.com', 'support')
  expect((await open(customised, '/staff/users')).status).toBe(200)
  const user = `/staff/users/api/users/${support.id}`
  expect((await open(customised, user, support.cookie)).status).toBe(200)
  const loans = await open(customised, `${user}/app/Loans`, support.cookie)
  expect(await loans.text()).toContain('Middlemarch')
  const remove = await customised.handle(
    new Request(`http://localhost:3000${user}`, {
      method: 'DELETE',
      headers: { 'x-dashboard': '1', cookie: support.cookie, origin: 'http://localhost:3000' },
    }),
  )
  expect(remove.status).toBe(403)
})
