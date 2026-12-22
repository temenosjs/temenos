import { expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { testApp } from 'temenos/testing'
import { adminOnly, app, opsRoutes, supportMayLook } from './dashboard'

type App = { handle: (request: Request) => Promise<Response> }
const open = async (target: App, headers: Record<string, string> = {}) =>
  (await target.handle(new Request('http://localhost/admin/jobs', { headers }))).status

it('the dashboard opens with the password only', async () => {
  const basic = (password: string) => ({ authorization: `Basic ${btoa(`me:${password}`)}` })
  expect(await open(app)).toBe(401)
  expect(await open(app, basic('not-the-password'))).toBe(401)
  expect(await open(app, basic('local-only-password'))).toBe(200)
})

it('allow() keeps strangers out', async () => {
  const quiet = { logger: { level: 'silent' as const } }
  expect(await open(createApp(quiet).use(adminOnly))).toBe(401)
  expect(await open(createApp(quiet).use(supportMayLook))).toBe(401)
})

it('the own admin routes answer an admin only', async () => {
  const t = testApp(createApp({ logger: { level: 'silent' } }).use(opsRoutes))
  const admin = t.as({ id: 'ada', role: 'admin' } as never)
  expect((await admin.ops['failed-jobs'].get()).data).toEqual([])
  expect((await t.as('bob').ops['failed-jobs'].get()).status).toBe(403)
  await t.stop()
})
