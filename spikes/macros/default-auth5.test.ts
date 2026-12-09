import { expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { routes } from './default-auth5'

const a = routes('/a')
  .get('/p', ({ user }) => user)
  .get('/o', () => 'open', { public: true })
// a second module + a "plugin" module composed through .use()
const b = routes('/b').get('/p', ({ user }) => user.id)
const app = new Elysia().use(a).use(b)
const call = (p: string, u?: string) =>
  app.handle(new Request(`http://localhost${p}`, { headers: u ? { 'x-user': u } : {} }))

it('module a private 401', async () => expect((await call('/a/p')).status).toBe(401))
it('module a public ok', async () => expect((await call('/a/o')).status).toBe(200))
it('module b private 401 / ok (guard composes across .use)', async () => {
  expect((await call('/b/p')).status).toBe(401)
  expect(await (await call('/b/p', 'z:admin')).text()).toBe('z')
})
