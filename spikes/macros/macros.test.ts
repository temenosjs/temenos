import { expect, it } from 'bun:test'
import { routes } from './macros'

const app = routes('/a')
  .get('/me', ({ user }) => user, { auth: true })
  .get('/open', ({ user }) => ({ anon: user === null }), { public: true })
  .get('/admin', () => 'ok', { auth: true, role: 'admin' })
  .get('/limited', () => 'ok', { rateLimit: { max: 1, per: 60 } })

const call = (path: string, user?: string) =>
  app.handle(new Request(`http://localhost/a${path}`, { headers: user ? { 'x-user': user } : {} }))

it('auth macro: 401 without user', async () => expect((await call('/me')).status).toBe(401))
it('auth macro: user typed and returned', async () =>
  expect(await (await call('/me', 'u1:admin')).json()).toEqual({ id: 'u1', role: 'admin' }))
it('public route works anonymously', async () =>
  expect(await (await call('/open')).json()).toEqual({ anon: true }))
it('role: 403 wrong role, 200 right role', async () => {
  expect((await call('/admin', 'u:student')).status).toBe(403)
  expect((await call('/admin', 'u:admin')).status).toBe(200)
})
it('rateLimit: 429 after max', async () => {
  expect((await call('/limited', 'rl:admin')).status).toBe(200)
  expect((await call('/limited', 'rl:admin')).status).toBe(429)
})
